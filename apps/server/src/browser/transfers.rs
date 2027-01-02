//! File bytes belong to the requesting viewer. Never publish a transfer ticket
//! in tab state or accept a host path, URL or Chromium handle from a viewer.
use super::{documents::Viewer, *};
use tokio::sync::{mpsc, oneshot};
use tuki_protocol::{BrowserEvent, TransferAction, TransferOffer};

const EXPIRED: &str = "The transfer expired or belongs to another window.";
const MAX_DOWNLOAD: u32 = 1024 * 1024 * 1024;
const MAX_UPLOAD: usize = 2 * 1024 * 1024;
const FAILED: &str =
    "Could not save a protected project download. Choose a direct public link up to 1 GiB.";
type Answer = oneshot::Sender<Result<Option<String>, String>>;
pub(super) struct Pending {
    ticket: String,
    viewer: Viewer,
    send: mpsc::Sender<(TransferAction, Answer)>,
}

enum Source {
    Picture {
        bytes: Vec<u8>,
        viewer: Viewer,
        navigation: u64,
    },
    Download {
        request: String,
    },
    Upload {
        node: u64,
    },
}

fn origin(url: &str) -> Option<String> {
    Some(
        reqwest::Url::parse(&web_url(url)?)
            .ok()?
            .origin()
            .ascii_serialization(),
    )
}

// Pin the directory before asking for permission or contacting the site.
// A linked replacement at the old project path is not the approved project.
struct DownloadRoot {
    path: std::path::PathBuf,
    directory: std::fs::File,
}

#[cfg(test)]
#[test]
fn refuse_downloads_to_a_replaced_directory() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let path = root.join("project");
    let target = root.join("elsewhere");
    std::fs::create_dir(&path).unwrap();
    std::fs::create_dir(&target).unwrap();
    let pinned = DownloadRoot::pin(&path).unwrap();
    let moved = std::fs::rename(&path, dir.path().join("old"));
    #[cfg(windows)]
    {
        assert!(moved.is_err());
        drop(pinned);
        std::fs::rename(&path, dir.path().join("old")).unwrap();
        junction::create(&target, &path).unwrap();
    }
    #[cfg(unix)]
    {
        moved.unwrap();
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(pinned.check().is_err());
        // Replace the path between the ownership check and file creation.
        // Creation and cancellation must both use the original directory.
        let (file, pending) = PartialDownload::create(pinned).unwrap();
        let original = root.join("old").join(&pending.name);
        let replacement = target.join(&pending.name);
        assert!(original.is_file());
        assert!(!replacement.exists());
        std::fs::write(&replacement, b"untouched").unwrap();
        drop(file);
        drop(pending);
        assert!(!original.exists());
        assert_eq!(std::fs::read(&replacement).unwrap(), b"untouched");
        std::fs::remove_file(replacement).unwrap();
    }
    assert!(DownloadRoot::pin(&path).is_err());
    assert_eq!(std::fs::read_dir(target).unwrap().count(), 0);
}

impl DownloadRoot {
    fn pin(path: &std::path::Path) -> std::io::Result<Self> {
        let canonical = path.canonicalize()?;
        if dunce::simplified(&canonical) != dunce::simplified(path) {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // Open directories without following reparse points. Keep the
            // project from being renamed while the download is pending.
            options
                .custom_flags(0x0200_0000 | 0x0020_0000)
                .share_mode(3);
        }
        let directory = options.open(&canonical)?;
        if !directory.metadata()?.is_dir() {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        Ok(Self {
            path: canonical,
            directory,
        })
    }
    fn check(&self) -> std::io::Result<()> {
        let other = Self::pin(&self.path)?;
        #[cfg(unix)]
        let identity = |file: &std::fs::File| -> std::io::Result<_> {
            use std::os::unix::fs::MetadataExt;
            let m = file.metadata()?;
            Ok((m.dev(), m.ino()))
        };
        #[cfg(windows)]
        let identity = |file: &std::fs::File| -> std::io::Result<_> {
            let info = winapi_util::file::information(file)?;
            Ok((info.volume_serial_number(), info.file_index()))
        };
        if identity(&other.directory)? != identity(&self.directory)? {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        Ok(())
    }
}

struct PartialDownload {
    #[cfg(windows)]
    temporary: tempfile::TempPath,
    #[cfg(unix)]
    name: String,
    // Keep the Windows directory lock through temporary file cleanup.
    root: DownloadRoot,
}

impl PartialDownload {
    #[cfg(unix)]
    fn create(root: DownloadRoot) -> std::io::Result<(std::fs::File, Self)> {
        use rustix::fs::{Mode, OFlags, openat};
        let name = format!("download-{}.download", uuid::Uuid::new_v4());
        let file = openat(
            &root.directory,
            name.as_str(),
            OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::from_raw_mode(0o600),
        )?;
        Ok((file.into(), Self { root, name }))
    }

    #[cfg(windows)]
    fn create(root: DownloadRoot) -> std::io::Result<(std::fs::File, Self)> {
        let file = tempfile::Builder::new()
            .prefix("download-")
            .rand_bytes(24)
            .suffix(".download")
            .tempfile_in(&root.path)?;
        let (file, temporary) = file.into_parts();
        Ok((file, Self { root, temporary }))
    }

    #[cfg(windows)]
    fn finish(self) -> Result<String, String> {
        self.root.check().map_err(|_| FAILED)?;
        let path = self.temporary.keep().map_err(|_| FAILED)?;
        Ok(path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(FAILED)?
            .to_owned())
    }

    #[cfg(unix)]
    fn finish(mut self) -> Result<String, String> {
        self.root.check().map_err(|_| FAILED)?;
        Ok(std::mem::take(&mut self.name))
    }
}

#[cfg(unix)]
impl Drop for PartialDownload {
    fn drop(&mut self) {
        if !self.name.is_empty() {
            let _ = rustix::fs::unlinkat(
                &self.root.directory,
                self.name.as_str(),
                rustix::fs::AtFlags::empty(),
            );
        }
    }
}

fn filename(header: &str) -> String {
    let candidate = header
        .split(';')
        .find_map(|field| field.trim().strip_prefix("filename="))
        .unwrap_or_default()
        .trim_matches('"');
    if candidate.is_empty()
        || candidate.len() > 150
        || candidate.starts_with('.')
        || !candidate
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b" .-_".contains(&b))
    {
        return "download".into();
    }
    candidate.to_owned()
}

impl Browser {
    pub(super) async fn picture_at(
        &self,
        id: &str,
        x: f64,
        y: f64,
        viewer: u64,
    ) -> Result<Option<String>, String> {
        if !(0.0..1.).contains(&x)
            || !(0.0..1.).contains(&y)
            || !self
                .tabs()
                .tabs
                .get(id)
                .is_some_and(|t| t.kind == TabKind::Web && t.owner.is_none())
        {
            return Err(EXPIRED.into());
        }
        let picture = uuid::Uuid::new_v4().to_string();
        let found = self
            .run_current(
                id,
                &json!({"type":"pictureAt","key":format!("{viewer}/{picture}"),"x":x,"y":y}),
            )
            .await?;
        Ok((found == true).then_some(picture))
    }
    pub(super) async fn save_picture(
        &self,
        id: &str,
        picture: &str,
        viewer: &Viewer,
        viewer_id: u64,
    ) -> Result<(), String> {
        const UNAVAILABLE: &str = "Choose a loaded picture up to 8 MiB on the current page.";
        let (frame, navigation) = {
            let tabs = self.tabs();
            let t = tabs
                .tabs
                .get(id)
                .filter(|t| t.kind == TabKind::Web && t.owner.is_none() && t.transfer.is_none())
                .ok_or(EXPIRED)?;
            (t.frame.clone().ok_or(EXPIRED)?, t.navigation)
        };
        uuid::Uuid::parse_str(picture).map_err(|_| EXPIRED)?;
        let (cdp, session) = self.session(id).await?;
        let selected = self
            .run_current(
                id,
                &json!({"type":"savePicture","key":format!("{viewer_id}/{picture}")}),
            )
            .await?;
        let url = selected.as_str().ok_or(EXPIRED)?;
        let site = origin(url).ok_or(UNAVAILABLE)?;
        // Only use the image already loaded in this frame. A fresh GET
        // could return different bytes or spend a single-use signed link.
        let tree = cdp
            .call(Some(&session), "Page.getResourceTree", json!({}))
            .await
            .map_err(|_| UNAVAILABLE)?;
        let resource = tree["frameTree"]["resources"]
            .as_array()
            .and_then(|resources| {
                resources.iter().find(|r| {
                    r["type"] == "Image"
                        && r["url"] == url
                        && r["contentSize"]
                            .as_f64()
                            .is_some_and(|size| size > 0. && size <= 8388608.)
                })
            })
            .ok_or(UNAVAILABLE)?;
        let ext = match resource["mimeType"].as_str() {
            Some("image/png") => "png",
            Some("image/jpeg") => "jpg",
            Some("image/webp") => "webp",
            Some("image/gif") => "gif",
            Some("image/avif") => "avif",
            _ => return Err(UNAVAILABLE.into()),
        };
        let raw = cdp
            .call(
                Some(&session),
                "Page.getResourceContent",
                json!({"frameId":frame,"url":url}),
            )
            .await
            .map_err(|_| UNAVAILABLE)?;
        let data = raw["content"]
            .as_str()
            .filter(|s| raw["base64Encoded"] == true && !s.is_empty() && s.len() <= 11184812)
            .ok_or(UNAVAILABLE)?;
        let bytes = BASE64_STANDARD.decode(data).map_err(|_| UNAVAILABLE)?;
        let offer = TransferOffer::Download {
            name: format!("picture.{ext}"),
            total: bytes.len() as u32,
        };
        if !self.offer(
            &cdp,
            &session,
            site,
            offer,
            Source::Picture {
                bytes,
                viewer: viewer.clone(),
                navigation,
            },
        ) {
            return Err(EXPIRED.into());
        }
        Ok(())
    }
    /// An agent cannot name the destination, share the signed-in browser's
    /// cookies, or follow a redirect with the original site's approval.
    pub(super) async fn download_link(
        &self,
        id: &str,
        reference: &str,
        workspace: &std::path::Path,
    ) -> Result<Value, String> {
        use tokio::io::AsyncWriteExt;
        let (agent, site, navigation) = {
            let mut tabs = self.tabs();
            let tab = tabs
                .tabs
                .get_mut(id)
                .filter(|t| t.kind == TabKind::Web)
                .ok_or(EXPIRED)?;
            (
                tab.sites.agent.clone().ok_or(EXPIRED)?,
                origin(&tab.url).ok_or(EXPIRED)?,
                tab.navigation,
            )
        };
        let link = json!({"type":"download","ref":reference});
        let path = workspace.to_path_buf();
        let root = tokio::task::spawn_blocking(move || DownloadRoot::pin(&path))
            .await
            .map_err(|_| FAILED)?
            .map_err(|_| FAILED)?;
        let target = self.run_current(id, &link).await?;
        let url = target
            .as_str()
            .filter(|url| origin(url).as_deref() == Some(&site))
            .ok_or(EXPIRED)?;
        let grant = agent
            .ask_site(site.clone(), tuki_protocol::SiteOperation::Download)
            .await?;
        let current = || {
            self.tabs()
                .tabs
                .get(id)
                .is_some_and(|t| t.navigation == navigation && t.kind == TabKind::Web)
        };
        self.check_visits(id).await?;
        if self.run_current(id, &link).await? != target
            || !agent.still_allowed(&grant).await
            || !current()
        {
            return Err(EXPIRED.into());
        }
        let mut response = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(180))
            .build()
            .map_err(|_| FAILED)?
            .get(url)
            .send()
            .await
            .map_err(|_| FAILED)?;
        if response.status() != 200
            || response
                .content_length()
                .is_some_and(|s| s > u64::from(MAX_DOWNLOAD))
        {
            return Err(FAILED.into());
        }
        let (file, pending) = tokio::task::spawn_blocking(move || {
            root.check()?;
            let (file, pending) = PartialDownload::create(root)?;
            pending.root.check()?;
            mark_download(&pending, &file, &site)?;
            Ok::<_, std::io::Error>((file, pending))
        })
        .await
        .map_err(|_| FAILED)?
        .map_err(|_| FAILED)?;
        let mut output = tokio::fs::File::from_std(file);
        let mut bytes = 0u64;
        let mut checked = std::time::Instant::now();
        while let Some(chunk) = response.chunk().await.map_err(|_| FAILED)? {
            bytes += chunk.len() as u64;
            if bytes > u64::from(MAX_DOWNLOAD) {
                return Err(FAILED.into());
            }
            if checked.elapsed() >= Duration::from_millis(250) {
                if !current() || !agent.still_allowed(&grant).await {
                    return Err(EXPIRED.into());
                }
                checked = std::time::Instant::now();
            }
            output.write_all(&chunk).await.map_err(|_| FAILED)?;
        }
        output.flush().await.map_err(|_| FAILED)?;
        drop(output);
        self.check_visits(id).await?;
        if !agent.still_allowed(&grant).await || !current() {
            return Err(EXPIRED.into());
        }
        Ok(json!({"file":pending.finish()?,"bytes":bytes}))
    }

    pub(super) fn offer_download(
        &self,
        cdp: &Cdp,
        session: &str,
        params: &Value,
        url: &str,
        disposition: &str,
        length: &str,
    ) -> bool {
        let Some(request) = params["requestId"].as_str() else {
            return false;
        };
        let Some(origin) = origin(url) else {
            return false;
        };
        let total = length.parse::<u64>().unwrap_or(0);
        if total > u64::from(MAX_DOWNLOAD) {
            return false;
        }
        self.offer(
            cdp,
            session,
            origin,
            TransferOffer::Download {
                name: filename(disposition),
                total: total as u32,
            },
            Source::Download {
                request: request.into(),
            },
        )
    }

    pub(super) fn offer_upload(&self, cdp: &Cdp, session: &str, params: &Value) -> bool {
        let Some(node) = params["backendNodeId"].as_u64() else {
            return false;
        };
        let site = {
            let mut tabs = self.tabs();
            let Some(tab) = tabs.by_session(session) else {
                return false;
            };
            if tab.frame.as_deref() != params["frameId"].as_str() || tab.frame.is_none() {
                return false;
            }
            origin(&tab.url)
        };
        let Some(site) = site else {
            return false;
        };
        self.offer(
            cdp,
            session,
            site,
            TransferOffer::Upload,
            Source::Upload { node },
        )
    }

    fn offer(
        &self,
        cdp: &Cdp,
        session: &str,
        origin: String,
        offer: TransferOffer,
        source: Source,
    ) -> bool {
        let mut tabs = self.tabs();
        let native = tabs.native.clone();
        let Some(tab) = tabs.by_session(session) else {
            return false;
        };
        if tab.owner.is_some() || tab.kind != TabKind::Web || tab.transfer.is_some() {
            return false;
        }
        let gesture = if let Source::Picture {
            viewer, navigation, ..
        } = &source
        {
            if tab.navigation != *navigation {
                return false;
            }
            let Ok(event) = viewer.clone().try_reserve_owned() else {
                return false;
            };
            PopupViewer {
                viewer: viewer.clone(),
                event,
            }
        } else {
            if tab
                .gesture
                .as_ref()
                .is_some_and(|(_, v)| native.as_ref().is_some_and(|n| n.same_channel(v)))
            {
                return false;
            }
            let Some(gesture) = tab.take_popup_viewer() else {
                return false;
            };
            gesture
        };
        let (send, mut requests) = mpsc::channel(1);
        let ticket = uuid::Uuid::new_v4().to_string();
        let viewer = gesture.viewer;
        let id = tab.id.clone();
        tab.transfer = Some(Pending {
            ticket: ticket.clone(),
            viewer: viewer.clone(),
            send,
        });
        // The save prompt may resize the viewport while Chromium is waiting
        // for the user's decision. Wake the socket without publishing the ticket.
        self.0.changes.send_modify(|_| {});
        gesture.event.send(BrowserEvent::Transfer {
            tab: id.clone(),
            ticket: ticket.clone(),
            origin: origin.clone(),
            offer,
        });
        let browser = self.clone();
        let cdp = cdp.clone();
        let session = session.to_owned();
        tokio::spawn(async move {
            let mut handle = None;
            let mut offset = 0;
            loop {
                let (action, reply) = tokio::select! {
                    _=viewer.closed()=>break,
                    _=tokio::time::sleep(Duration::from_secs(90))=>break,
                    request=requests.recv()=>match request {Some(r)=>r,None=>break},
                };
                if !browser.current_transfer(&id, &ticket) {
                    break;
                }
                match (&source, action) {
                    (_, TransferAction::Cancel) => {
                        let _ = reply.send(Ok(None));
                        break;
                    }
                    (Source::Picture { bytes, .. }, TransferAction::Read { offset: expected })
                        if expected == offset =>
                    {
                        let start = offset as usize;
                        let end = (start + 262144).min(bytes.len());
                        let chunk =
                            (start < end).then(|| BASE64_STANDARD.encode(&bytes[start..end]));
                        if reply.send(Ok(chunk)).is_err() || start == end {
                            break;
                        }
                        offset = end as u32;
                    }
                    (Source::Download { request }, TransferAction::Read { offset: expected })
                        if expected == offset =>
                    {
                        let result =
                            read_chunk(&cdp, &session, request, &mut handle, &mut offset).await;
                        let finished = !matches!(&result, Ok(Some(_)));
                        if reply.send(result).is_err() || finished {
                            break;
                        }
                    }
                    (Source::Upload { node }, TransferAction::Upload { name, data }) => {
                        let result = browser
                            .set_file(&id, &ticket, *node, &origin, name, data)
                            .await;
                        let _ = reply.send(result.map(|_| None));
                        break;
                    }
                    _ => {
                        let _ = reply.send(Err(EXPIRED.into()));
                        break;
                    }
                }
            }
            if let Some(handle) = handle {
                cdp.send(Some(&session), "IO.close", json!({"handle":handle}));
            }
            if let Source::Download { request } = source {
                cdp.send(
                    Some(&session),
                    "Fetch.failRequest",
                    json!({"requestId":request,"errorReason":"Aborted"}),
                );
            }
            if let Some(tab) = browser.tabs().by_session(&session)
                && tab.transfer.as_ref().is_some_and(|p| p.ticket == ticket)
            {
                tab.transfer = None;
            }
        });
        true
    }

    fn current_transfer(&self, id: &str, ticket: &str) -> bool {
        self.tabs()
            .tabs
            .get(id)
            .and_then(|tab| tab.transfer.as_ref())
            .is_some_and(|p| p.ticket == ticket && !p.viewer.is_closed())
    }

    pub(super) async fn transfer(
        &self,
        id: &str,
        ticket: &str,
        viewer: &Viewer,
        action: TransferAction,
    ) -> Result<Option<String>, String> {
        let (reply, rx) = oneshot::channel();
        {
            let tabs = self.tabs();
            let pending = tabs
                .tabs
                .get(id)
                .and_then(|t| t.transfer.as_ref())
                .filter(|p| p.ticket == ticket && p.viewer.same_channel(viewer))
                .ok_or(EXPIRED)?;
            pending
                .send
                .try_send((action, reply))
                .map_err(|_| EXPIRED)?;
        }
        rx.await.map_err(|_| EXPIRED.to_owned())?
    }

    async fn set_file(
        &self,
        id: &str,
        ticket: &str,
        node: u64,
        origin: &str,
        name: String,
        data: String,
    ) -> Result<(), String> {
        if name.is_empty()
            || name.len() > 255
            || name.contains(['/', '\\', ':'])
            || name.chars().any(char::is_control)
            || data.len() > MAX_UPLOAD.div_ceil(3) * 4
            || BASE64_STANDARD
                .decode(&data)
                .map_or(true, |d| d.len() > MAX_UPLOAD)
        {
            return Err("Choose one file up to 2 MiB.".into());
        }
        let (cdp, session) = self.session(id).await?;
        let world = self.world(&cdp, &session, id).await?;
        let resolved = cdp
            .call(
                Some(&session),
                "DOM.resolveNode",
                json!({"backendNodeId":node,"executionContextId":world}),
            )
            .await?;
        let object = resolved["object"]["objectId"].as_str().ok_or(EXPIRED)?;
        let result = if self.current_transfer(id, ticket) {
            cdp.call(Some(&session),"Runtime.callFunctionOn",json!({
                "objectId":object,"returnByValue":true,
                "functionDeclaration":r#"function(origin,name,data) {
                    if(location.origin!==origin || !this.isConnected || this.ownerDocument!==document ||
                       !(this instanceof HTMLInputElement) || this.type!=='file' || this.webkitdirectory || this.disabled) return false;
                    const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
                    const transfer=new DataTransfer();
                    transfer.items.add(new File([bytes],name));
                    this.files=transfer.files;
                    this.dispatchEvent(new Event('input',{bubbles:true}));
                    this.dispatchEvent(new Event('change',{bubbles:true}));
                    return true;
                }"#,
                "arguments":[{"value":origin},{"value":name},{"value":data}]
            })).await
        } else {
            Err(EXPIRED.into())
        };
        cdp.send(
            Some(&session),
            "Runtime.releaseObject",
            json!({"objectId":object}),
        );
        if result?["result"]["value"] != true {
            return Err(EXPIRED.into());
        }
        Ok(())
    }
}

fn mark_download(
    _pending: &PartialDownload,
    _file: &std::fs::File,
    _site: &str,
) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::io::Write;
        let mut marker = _pending.temporary.as_os_str().to_owned();
        marker.push(":Zone.Identifier");
        std::fs::File::create_new(marker)?.write_all(b"[ZoneTransfer]\r\nZoneId=3\r\n")?;
    }
    #[cfg(target_os = "macos")]
    {
        let timestamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        rustix::fs::fsetxattr(
            _file,
            "com.apple.quarantine",
            format!("0083;{timestamp:x};Tuki;").as_bytes(),
            rustix::fs::XattrFlags::CREATE,
        )?;
    }
    #[cfg(target_os = "linux")]
    rustix::fs::fsetxattr(
        _file,
        "user.xdg.origin.url",
        _site.as_bytes(),
        rustix::fs::XattrFlags::CREATE,
    )?;
    Ok(())
}

async fn read_chunk(
    cdp: &Cdp,
    session: &str,
    request: &str,
    handle: &mut Option<String>,
    offset: &mut u32,
) -> Result<Option<String>, String> {
    if handle.is_none() {
        let stream = cdp
            .call(
                Some(session),
                "Fetch.takeResponseBodyAsStream",
                json!({"requestId":request}),
            )
            .await?;
        *handle = Some(stream["stream"].as_str().ok_or(EXPIRED)?.to_owned());
    }
    let read = cdp
        .call(
            Some(session),
            "IO.read",
            json!({"handle":handle,"size":262144}),
        )
        .await?;
    let data = read["data"].as_str().ok_or(EXPIRED)?;
    if data.is_empty() && read["eof"] == true {
        return Ok(None);
    }
    let bytes = if read["base64Encoded"] == true {
        BASE64_STANDARD.decode(data).map_err(|_| EXPIRED)?
    } else {
        data.as_bytes().to_vec()
    };
    if bytes.is_empty() || bytes.len() > 262148 || bytes.len() > (MAX_DOWNLOAD - *offset) as usize {
        return Err("The download stalled or exceeded 1 GiB.".into());
    }
    *offset += bytes.len() as u32;
    Ok(Some(BASE64_STANDARD.encode(bytes)))
}
