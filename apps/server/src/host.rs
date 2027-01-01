//! ACP client services. A user decision is required for each file access or process launch.
use crate::runtime::WriteReview;
use crate::runtime::jobs::{self, Jobs, Ticket};
use agent_client_protocol::v1::{Responder, schema as acp};
use std::{
    collections::HashMap,
    io,
    path::{Component, Path, PathBuf},
    process::Stdio,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
    sync::{oneshot, watch},
};
use tuki_protocol::{PermissionOption, ServerMessage};

const LIMIT: usize = 2 * 1024 * 1024;
pub(super) enum Request {
    Read(
        acp::ReadTextFileRequest,
        Responder<acp::ReadTextFileResponse>,
    ),
    Write(
        acp::WriteTextFileRequest,
        Responder<acp::WriteTextFileResponse>,
    ),
    Create(
        acp::CreateTerminalRequest,
        Responder<acp::CreateTerminalResponse>,
    ),
    Output(
        acp::TerminalOutputRequest,
        Responder<acp::TerminalOutputResponse>,
    ),
    Kill(
        acp::KillTerminalRequest,
        Responder<acp::KillTerminalResponse>,
    ),
    Wait(
        acp::WaitForTerminalExitRequest,
        Responder<acp::WaitForTerminalExitResponse>,
    ),
    Release(
        acp::ReleaseTerminalRequest,
        Responder<acp::ReleaseTerminalResponse>,
    ),
}

impl Request {
    pub fn owner(&self) -> &acp::SessionId {
        use Request::*;
        match self {
            Read(r, _) => &r.session_id,
            Write(r, _) => &r.session_id,
            Create(r, _) => &r.session_id,
            Output(r, _) => &r.session_id,
            Kill(r, _) => &r.session_id,
            Wait(r, _) => &r.session_id,
            Release(r, _) => &r.session_id,
        }
    }
    fn cancelled(&self) -> bool {
        match self {
            Self::Read(_, r) => r.cancellation().is_cancelled(),
            Self::Write(_, r) => r.cancellation().is_cancelled(),
            Self::Create(_, r) => r.cancellation().is_cancelled(),
            _ => false,
        }
    }
}
// Track only terminals this session launched after approval. A child can
// outlive its terminal card, so ownership ends at process exit.
#[derive(Default, Clone)]
pub(crate) struct Processes {
    ids: std::sync::Arc<std::sync::Mutex<std::collections::HashSet<u32>>>,
    queue: std::sync::Arc<Jobs>,
    thread: Option<String>,
}

impl Processes {
    pub(crate) fn managed(queue: std::sync::Arc<Jobs>, thread: Option<String>) -> Self {
        Self {
            queue,
            thread,
            ..Self::default()
        }
    }
    pub(crate) fn ids(&self) -> Vec<u32> {
        self.ids.lock().unwrap().iter().copied().collect()
    }
    fn track(&self, id: u32) -> Running {
        self.ids.lock().unwrap().insert(id);
        Running(self.clone(), id)
    }
}
struct Running(Processes, u32);
impl Drop for Running {
    fn drop(&mut self) {
        self.0.ids.lock().unwrap().remove(&self.1);
    }
}

struct Preview {
    request: Request,
    root: PathBuf,
    result: oneshot::Receiver<Result<(WriteReview, String), &'static str>>,
}

pub(super) struct Host {
    pub processes: Processes,
    pub checkpoints: crate::runtime::Checkpoints,
    pub owner: Option<String>,
    pending: HashMap<String, (Request, PathBuf, Option<WriteReview>)>,
    previews: Vec<Preview>,
    terminals: HashMap<acp::TerminalId, Terminal>,
    approved: Vec<(String, Request, PathBuf, Ticket)>,
}

impl Host {
    pub fn new(checkpoints: crate::runtime::Checkpoints, processes: Processes) -> Self {
        Self {
            checkpoints,
            processes,
            owner: None,
            pending: HashMap::new(),
            previews: Vec::new(),
            terminals: HashMap::new(),
            approved: Vec::new(),
        }
    }
    pub fn owns_terminal(&self, id: &str) -> bool {
        self.terminals
            .contains_key(&acp::TerminalId::new(id.to_owned()))
    }

    pub fn running(&self) -> bool {
        self.terminals
            .values()
            .any(|t| t.output.borrow().raw.exit_status.is_none())
    }

    pub fn stop(&mut self, id: String) -> bool {
        self.terminals
            .get_mut(&acp::TerminalId::new(id))
            .filter(|t| t.output.borrow().raw.exit_status.is_none())
            .and_then(|t| t.kill.take())
            .is_some()
    }

    pub fn previews(
        &self,
        owner: &str,
        updates: &crate::updates::Updates,
        out: &mut Vec<tuki_protocol::OutputPreview>,
    ) {
        for (id, terminal) in &self.terminals {
            let Some(call) = updates.linked.get(&id.to_string()) else {
                continue;
            };
            let output = terminal.output.borrow();
            if output.raw.exit_status.is_some() {
                continue;
            }
            out.push(tuki_protocol::OutputPreview {
                owner: owner.to_owned(),
                kind: tuki_protocol::LiveKind::Hosted,
                id: id.to_string(),
                tool_id: Some(call.tool_call_id.to_string()),
                text: crate::runtime::agent_tools::secrets::output_preview(output.display()),
            });
        }
    }

    pub fn snapshot(&self, r: &Request) -> Option<(String, String)> {
        if let Request::Release(r, _) = r {
            return self.terminals.get(&r.terminal_id).map(|t| {
                (
                    r.terminal_id.to_string(),
                    t.output.borrow().display().to_owned(),
                )
            });
        }
        None
    }
    pub fn outstanding(&self) -> impl Iterator<Item = &String> {
        self.pending.keys()
    }
    pub fn waiting(&self) -> bool {
        !self.approved.is_empty() || !self.previews.is_empty()
    }
    pub fn withdrawn(&mut self) -> Option<String> {
        // Session::next already wakes to observe cancelled ACP requests. Keep
        // the responder here until spawn so cancellation can still withdraw it.
        let mut i = 0;
        while i < self.approved.len() {
            let (_, request, _, ticket) = &mut self.approved[i];
            if request.cancelled() {
                self.approved.remove(i);
            } else if ticket.admitted() {
                let (id, request, root, ticket) = self.approved.remove(i);
                self.create(&id, request, root, Some(ticket));
            } else {
                i += 1;
            }
        }
        let id = self
            .pending
            .iter()
            .find(|(_, (r, _, _))| r.cancelled())
            .map(|(k, _)| k.clone())?;
        self.pending.remove(&id);
        Some(id)
    }
    pub fn cancel(&mut self) {
        self.clear();
        self.terminals.clear();
    }
    pub fn clear(&mut self) {
        for (_, request, _, _) in self.approved.drain(..) {
            deny(request);
        }
        for Preview { request, .. } in self.previews.drain(..) {
            deny(request);
        }
        for (_, (request, _, _)) in self.pending.drain() {
            deny(request);
        }
    }
    pub fn request(
        &mut self,
        request: Request,
        roots: &[PathBuf],
        workspace: &Path,
        running: bool,
    ) -> Option<ServerMessage> {
        use Request::*;
        let path = match &request {
            Read(r, _) => Some(&r.path),
            Write(r, _) => Some(&r.path),
            Create(r, _) => r.cwd.as_ref().or(roots.first()),
            _ => {
                self.control(request);
                return None;
            }
        };
        if !running {
            deny(request);
            return None;
        }
        let Some(root) = roots
            .iter()
            .find(|base| path.is_some_and(|p| p.starts_with(base)))
        else {
            return refuse(request, "Choose a file inside an allowed project folder.");
        };
        if self.pending.len() + self.previews.len() >= 8 {
            return refuse(request, "Wait for a pending review to finish.");
        }
        let (title, detail) = match &request {
            Read(r, _) => {
                let path = r.path.display().to_string();
                if path.chars().any(char::is_control) {
                    deny(request);
                    return None;
                }
                ("Read project file", path)
            }
            Write(r, _) => {
                // Session::next can be interrupted by another command. Keep the
                // responder with the host while the blocking read runs.
                let project = root.clone();
                let workspace = workspace.to_owned();
                let write = r.clone();
                let (tx, rx) = oneshot::channel();
                tokio::task::spawn_blocking(move || {
                    let _ = tx.send(WriteReview::prepare(&project, &workspace, &write));
                });
                self.previews.push(Preview {
                    request,
                    root: root.clone(),
                    result: rx,
                });
                return None;
            }
            Create(r, _) => (
                "Run command on this computer",
                format!(
                    "Folder: {:?}\nProgram: {:?}\nArguments: {:?}\nEnvironment: {:?}",
                    r.cwd.as_ref().unwrap_or(root),
                    r.command,
                    r.args,
                    r.env
                ),
            ),
            _ => {
                self.control(request);
                return None;
            }
        };
        self.ask(request, root.clone(), title, detail, None)
    }
    pub fn preview(&mut self) -> Option<ServerMessage> {
        let mut i = 0;
        while i < self.previews.len() {
            let result = self.previews[i].result.try_recv();
            if matches!(result, Err(oneshot::error::TryRecvError::Empty)) {
                i += 1;
                continue;
            }
            let Preview { request, root, .. } = self.previews.swap_remove(i);
            if request.cancelled() {
                continue;
            }
            let (review, detail) = match result {
                Ok(Ok(preview)) => preview,
                Ok(Err(reason)) => return refuse(request, reason),
                Err(_) => return refuse(request, "The change preview could not be prepared."),
            };
            return self.ask(request, root, "Replace project file", detail, Some(review));
        }
        None
    }
    fn ask(
        &mut self,
        request: Request,
        root: PathBuf,
        title: &str,
        detail: String,
        review: Option<WriteReview>,
    ) -> Option<ServerMessage> {
        if detail.len() > LIMIT {
            return refuse(request, "The change preview exceeds 2 MiB.");
        }
        let request_id = format!("host-{}", uuid::Uuid::new_v4());
        let presentation = review
            .as_ref()
            .map(|_| tuki_protocol::PermissionPresentation::Patch);
        self.pending
            .insert(request_id.clone(), (request, root, review));
        Some(ServerMessage::Permission {
            can_deny_with_note: None,
            presentation,
            tool_id: None,
            owner: self.owner.clone(),
            request_id,
            title: title.into(),
            detail,
            has_input: Some(true),
            options: vec![PermissionOption {
                id: "once".into(),
                name: "Allow once".into(),
                kind: "allow_once".into(),
            }],
        })
    }
    pub fn respond(&mut self, id: &str, allow: bool) {
        let Some((request, root, review)) = self.pending.remove(id) else {
            return;
        };
        if request.cancelled() {
            return;
        }
        if !allow {
            deny(request);
            return;
        }
        match request {
            Request::Read(r, reply) => {
                tokio::task::spawn_blocking(move || {
                    let result = read(&root, &r)
                        .map(acp::ReadTextFileResponse::new)
                        .map_err(failure);
                    let _ = reply.respond_with_result(result);
                });
            }
            Request::Write(r, reply) => {
                let checkpoints = self.checkpoints.clone();
                tokio::spawn(async move {
                    let result = checkpoints
                        .write(root, r, review.expect("write preview"))
                        .await
                        .map(|_| acp::WriteTextFileResponse::new())
                        .map_err(failure);
                    let _ = reply.respond_with_result(result);
                });
            }
            Request::Create(ref r, _) if self.terminals.len() + self.approved.len() < 16 => {
                let resource = jobs::classify(&r.command, r.args.iter().map(String::as_str));
                if resource != tuki_protocol::JobResource::Light {
                    match self.processes.queue.enqueue(
                        resource,
                        "Agent command".into(),
                        self.processes.thread.clone(),
                        None,
                        None,
                    ) {
                        Ok(ticket) => self.approved.push((id.into(), request, root, ticket)),
                        Err(_) => deny(request),
                    }
                } else {
                    self.create(id, request, root, None);
                }
            }
            other => deny(other),
        }
    }

    fn create(&mut self, id: &str, request: Request, root: PathBuf, ticket: Option<Ticket>) {
        if let Request::Create(r, reply) = request {
            if reply.cancellation().is_cancelled() {
                return;
            }
            let result = Terminal::start(&root, r, &self.processes, ticket)
                .map(|terminal| {
                    let key = acp::TerminalId::new(id.to_owned());
                    self.terminals.insert(key.clone(), terminal);
                    acp::CreateTerminalResponse::new(key)
                })
                .map_err(failure);
            let _ = reply.respond_with_result(result);
        }
    }
    fn control(&mut self, request: Request) {
        use Request::*;
        match request {
            Output(r, reply) => {
                let result = self
                    .terminals
                    .get(&r.terminal_id)
                    .map(|t| t.output.borrow().raw.clone())
                    .ok_or_else(agent_client_protocol::Error::invalid_params);
                let _ = reply.respond_with_result(result);
            }
            Kill(r, reply) => {
                let result = self
                    .terminals
                    .get_mut(&r.terminal_id)
                    .map(|t| {
                        t.kill.take();
                        acp::KillTerminalResponse::new()
                    })
                    .ok_or_else(agent_client_protocol::Error::invalid_params);
                let _ = reply.respond_with_result(result);
            }
            Release(r, reply) => {
                let result = self
                    .terminals
                    .remove(&r.terminal_id)
                    .map(|_| acp::ReleaseTerminalResponse::new())
                    .ok_or_else(agent_client_protocol::Error::invalid_params);
                let _ = reply.respond_with_result(result);
            }
            Wait(r, reply) => {
                let Some(t) = self.terminals.get(&r.terminal_id) else {
                    let _ =
                        reply.respond_with_error(agent_client_protocol::Error::invalid_params());
                    return;
                };
                let mut output = t.output.clone();
                tokio::spawn(async move {
                    let result = output
                        .wait_for(|o| o.raw.exit_status.is_some())
                        .await
                        .ok()
                        .and_then(|o| o.raw.exit_status.clone())
                        .map(acp::WaitForTerminalExitResponse::new)
                        .ok_or_else(agent_client_protocol::Error::invalid_params);
                    let _ = reply.respond_with_result(result);
                });
            }
            other => deny(other),
        }
    }
}

fn refuse(request: Request, reason: &'static str) -> Option<ServerMessage> {
    let Request::Write(_, reply) = request else {
        deny(request);
        return None;
    };
    let message = format!("Tuki blocked the file write. {reason}");
    let _ = reply.respond_with_error(agent_client_protocol::Error::new(
        agent_client_protocol::ErrorCode::INVALID_PARAMS,
        message.clone(),
    ));
    Some(ServerMessage::Notice {
        message,
        failed_session_change: None,
    })
}

pub(super) fn deny(request: Request) {
    use Request::*;
    let message = "Request declined or unavailable.";
    let _ = match request {
        Read(_, r) => r.respond_with_internal_error(message),
        Write(_, r) => r.respond_with_internal_error(message),
        Create(_, r) => r.respond_with_internal_error(message),
        Output(_, r) => r.respond_with_internal_error(message),
        Kill(_, r) => r.respond_with_internal_error(message),
        Wait(_, r) => r.respond_with_internal_error(message),
        Release(_, r) => r.respond_with_internal_error(message),
    };
}

fn failure(error: io::Error) -> agent_client_protocol::Error {
    agent_client_protocol::Error::new(
        agent_client_protocol::ErrorCode::INTERNAL_ERROR,
        error.to_string(),
    )
}

pub fn in_workspace(root: &Path, path: &Path) -> bool {
    path == root || checked(root, path).is_ok()
}
fn checked(root: &Path, path: &Path) -> io::Result<PathBuf> {
    let denied = || io::Error::other("Choose a path inside the project.");
    let rel = path.strip_prefix(root).map_err(|_| denied())?;
    for part in rel.components() {
        let Component::Normal(name) = part else {
            return Err(denied());
        };
        let name = name.to_string_lossy();
        if name.eq_ignore_ascii_case(".git") || cfg!(windows) && name.contains(':') {
            return Err(denied());
        }
    }
    let file = path.canonicalize()?;
    let base = root.canonicalize()?;
    let actual = file.strip_prefix(&base).map_err(|_| denied())?;
    if actual
        .components()
        .any(|p| p.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err(denied());
    }
    Ok(file)
}

fn read(root: &Path, r: &acp::ReadTextFileRequest) -> io::Result<String> {
    use std::io::Read;
    let file = checked(root, &r.path)?;
    if !file.is_file() {
        return Err(io::Error::other("Expected a regular file."));
    }
    let mut text = String::new();
    std::fs::File::open(file)?
        .take((LIMIT + 1) as u64)
        .read_to_string(&mut text)?;
    if text.len() > LIMIT || text.contains('\0') {
        return Err(io::Error::other("Expected UTF-8 text up to 2 MiB."));
    }
    Ok(text
        .split_inclusive('\n')
        .skip(r.line.unwrap_or(1).saturating_sub(1) as usize)
        .take(r.limit.unwrap_or(u32::MAX) as usize)
        .collect())
}

// ACP reads the original bytes. Display and release share a separately masked
// suffix, so a small outputByteLimit cannot cut the prefix off a credential.
struct Capture {
    raw: acp::TerminalOutputResponse,
    masked: String,
    remaining: usize,
    limit: usize,
}

impl Capture {
    fn new(limit: usize) -> Self {
        Self {
            raw: acp::TerminalOutputResponse::new("", false),
            masked: String::new(),
            remaining: 0,
            limit,
        }
    }
    fn display(&self) -> &str {
        &self.masked[self
            .masked
            .ceil_char_boundary(self.masked.len().saturating_sub(self.limit))..]
    }
    fn push(&mut self, text: &str) {
        let start = self.masked.len();
        self.masked.push_str(text);
        crate::runtime::agent_tools::secrets::redact_text(
            &mut self.masked,
            start,
            &mut self.remaining,
        );
        // Preserve enough context to recognize a split prefix even at a tiny limit.
        let keep = self.limit.max(64);
        if self.masked.len() > keep {
            self.masked
                .drain(..self.masked.ceil_char_boundary(self.masked.len() - keep));
        }
        self.raw.output.push_str(text);
        if self.raw.output.len() > self.limit {
            let start = self
                .raw
                .output
                .ceil_char_boundary(self.raw.output.len() - self.limit);
            self.raw.output.drain(..start);
            self.raw.truncated = true;
        }
    }
}

struct Terminal {
    kill: Option<oneshot::Sender<()>>,
    output: watch::Receiver<Capture>,
}
impl Terminal {
    fn start(
        root: &Path,
        r: acp::CreateTerminalRequest,
        processes: &Processes,
        ticket: Option<Ticket>,
    ) -> io::Result<Self> {
        let cwd = checked(root, r.cwd.as_deref().unwrap_or(root))?;
        let mut cmd = Command::new(r.command);
        cmd.current_dir(cwd)
            .args(r.args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        for var in r.env {
            cmd.env(var.name, var.value);
        }
        for (key, _) in std::env::vars_os() {
            if key
                .to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("TUKI_")
            {
                cmd.env_remove(key);
            }
        }
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let mut child = cmd.spawn()?;
        if let Some(slot) = &ticket {
            slot.started();
        }
        let process = child.id().map(|pid| processes.track(pid));
        let (kill, stop) = oneshot::channel();
        let limit = r
            .output_byte_limit
            .unwrap_or(LIMIT as u64)
            .min(LIMIT as u64) as usize;
        let (tx, output) = watch::channel(Capture::new(limit));
        let stdout = child.stdout.take().expect("piped stdout");
        let stderr = child.stderr.take().expect("piped stderr");
        tokio::spawn(async move {
            let mut a = tokio::spawn(capture(stdout, tx.clone()));
            let mut b = tokio::spawn(capture(stderr, tx.clone()));
            let status = tokio::select! {
                result=child.wait()=>result,
                _=stop=>{let _=child.start_kill();child.wait().await}
            };
            drop(process);
            drop(ticket);
            if tokio::time::timeout(std::time::Duration::from_secs(1), async {
                let _ = tokio::join!(&mut a, &mut b);
            })
            .await
            .is_err()
            {
                a.abort();
                b.abort();
            }
            let code = status.ok().and_then(|s| s.code()).map(|c| c as u32);
            tx.send_modify(|o| {
                o.raw.exit_status = Some(acp::TerminalExitStatus::new().exit_code(code))
            });
        });
        Ok(Self {
            kill: Some(kill),
            output,
        })
    }
}

async fn capture(mut pipe: impl AsyncRead + Unpin, tx: watch::Sender<Capture>) {
    let mut buf = [0; 8192];
    let mut bytes = Vec::new();
    while let Ok(n) = pipe.read(&mut buf).await {
        bytes.extend_from_slice(&buf[..n]);
        let end = match std::str::from_utf8(&bytes) {
            Err(e) if e.error_len().is_none() && n != 0 => e.valid_up_to(),
            _ => bytes.len(),
        };
        let text = String::from_utf8_lossy(&bytes[..end]);
        tx.send_modify(|o| o.push(&text));
        bytes.drain(..end);
        if n == 0 {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_parent_traversal_and_git_metadata() {
        let root = std::env::current_dir().unwrap();
        assert!(checked(&root, &root.join("..")).is_err());
        assert!(checked(&root, &root.join(".git/config")).is_err());
        assert!(checked(&root, &root.join("Cargo.toml")).is_ok());
        assert!(checked(&root, &root.join("Cargo.toml:stream")).is_err());
    }

    #[test]
    fn writing_outside_the_workspace_is_denied_even_if_the_parent_exists() {
        let root = std::env::current_dir().unwrap();
        let outside = root
            .parent()
            .unwrap()
            .join("nonexistent-tuki-denied-write.txt");
        let request = acp::WriteTextFileRequest::new("test", outside, "blocked");
        assert!(WriteReview::prepare(&root, &root, &request).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn unix_file_requests_keep_literal_colons_and_backslashes() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root).unwrap();
        for name in [":file", r"one\two"] {
            let file = root.join(name);
            std::fs::write(&file, "old").unwrap();
            assert_eq!(checked(&root, &file).unwrap(), file.canonicalize().unwrap());
            let request = acp::WriteTextFileRequest::new("test", file, "new");
            assert!(
                WriteReview::prepare(&root, &root, &request)
                    .unwrap()
                    .1
                    .contains(name)
            );
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn hosted_output_masks_split_credentials_before_the_adapter_limit() {
        for limit in [0, 4, 36] {
            let mut output = Capture::new(limit);
            for piece in ["tuki_se", "cret_01234567-89ab-", "cdef-0123-456789abcdef"] {
                output.push(piece);
                assert!(!output.display().contains("0123"));
                assert!(!output.display().contains("cdef"));
            }
            assert!(output.raw.truncated);
            if limit == 36 {
                assert!(output.raw.output.ends_with("456789abcdef"));
                assert_eq!(output.display(), "[credential hidden]");
            }
        }
    }

    #[tokio::test]
    async fn terminal_output_keeps_a_valid_utf8_suffix() {
        let (tx, rx) = watch::channel(Capture::new(3));
        capture("abc\u{20ac}x".as_bytes(), tx).await;
        assert!(rx.borrow().raw.truncated);
        assert_eq!(rx.borrow().raw.output, "x");
    }
}
