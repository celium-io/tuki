//! The working folder determines the project. Only the instructions go to
//! the agent automatically. No context text is copied into the thread record.
use crate::runtime::{Data, Hub, LabFeature, Result, Thread, agent_tools, projects, uuid};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{ErrorKind, Read, Write},
    path::Path,
};
use tuki_protocol::{ProjectContext, ProjectEdit};

const FILES: [&str; 3] = ["instructions.md", "memory.md", "notes.md"];
const MAX_BYTES: usize = 32_000;
const INVALID: &str = "Use UTF-8 text up to 32,000 bytes per project file.";
const UNAVAILABLE: &str = "Use regular, unlinked files in the project context folder.";
const CHANGED: &str = "Project context changed. Reload it before saving.";

fn check_text(text: &str) -> Result<()> {
    if text.len() > MAX_BYTES || text.contains('\0') {
        return Err(INVALID.into());
    }
    let mut filtered = text.to_owned();
    agent_tools::secrets::redact_text(&mut filtered, 0, &mut 0);
    if filtered != text {
        return Err("Remove the temporary credential from the project file.".into());
    }
    Ok(())
}

pub(in crate::runtime) fn regular(path: &Path) -> Result<Option<fs::File>> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Ok(m) if m.is_file() => {}
        _ => return Err(UNAVAILABLE.into()),
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt as _;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = options.open(path).map_err(|_| UNAVAILABLE)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(UNAVAILABLE.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        if meta.nlink() != 1 {
            return Err(UNAVAILABLE.into());
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt as _;
        if meta.file_attributes() & 0x400 != 0
            || winapi_util::file::information(&file)?.number_of_links() != 1
        {
            return Err(UNAVAILABLE.into());
        }
    }
    Ok(Some(file))
}

pub(in crate::runtime) fn instructions(project: &str) -> Result<Option<String>> {
    let Some(dir) = projects::existing_context_dir(project)? else {
        return Ok(None);
    };
    Ok(read(&dir.join(FILES[0]))?.filter(|text| !text.trim().is_empty()))
}

fn read(path: &Path) -> Result<Option<String>> {
    let Some(file) = regular(path)? else {
        return Ok(None);
    };
    let mut text = String::new();
    file.take(MAX_BYTES as u64 + 1)
        .read_to_string(&mut text)
        .map_err(|_| INVALID)?;
    check_text(&text)?;
    Ok(Some(text))
}

pub(in crate::runtime) fn replace(path: &Path, text: &str) -> Result<()> {
    let temp = path.with_file_name(format!(".{}.partial", uuid()));
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options.open(&temp)?;
    let publish = || -> Result<()> {
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)?;
        Ok(())
    };
    let result = publish();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn revision(id: &str, texts: &[String; 3]) -> Result<String> {
    Ok(URL_SAFE_NO_PAD.encode(Sha256::digest(serde_json::to_vec(&(id, texts))?)))
}

fn documents(id: &str, dir: &Path, edit: Option<ProjectEdit>) -> Result<(ProjectContext, bool)> {
    let paths = FILES.map(|name| dir.join(name));
    let old = [read(&paths[0])?, read(&paths[1])?, read(&paths[2])?];
    let mut texts = old.clone().map(Option::unwrap_or_default);
    let mut changed = false;
    if let Some(edit) = edit {
        if revision(id, &texts)? != edit.revision {
            return Err(CHANGED.into());
        }
        let next = [edit.instructions, edit.memory, edit.notes];
        for text in &next {
            check_text(text)?;
        }
        changed = next[0] != texts[0];
        // Publish instructions last. A failing notes edit must never change the
        // rules the next session uses. Restore other files on a failed write.
        for i in (0..paths.len()).rev() {
            if texts[i] == next[i] {
                continue;
            }
            if let Err(error) = replace(&paths[i], &next[i]) {
                for j in i + 1..paths.len() {
                    if texts[j] != next[j] {
                        match &old[j] {
                            Some(before) => replace(&paths[j], before)?,
                            None => fs::remove_file(&paths[j])?,
                        }
                    }
                }
                return Err(error);
            }
        }
        texts = next;
    }
    let revision = revision(id, &texts)?;
    let [instructions, memory, notes] = texts;
    Ok((
        ProjectContext {
            instructions,
            memory,
            notes,
            revision,
            directory: dir.to_str().ok_or(UNAVAILABLE)?.to_owned(),
            applied: false,
        },
        changed,
    ))
}

impl Data {
    fn context_owner(&self, thread_id: &str, project_id: &str) -> Result<&Thread> {
        let thread = self.threads.get(thread_id).ok_or(CHANGED)?;
        let root = &thread.meta.workspace;
        self.check(root)?;
        if self.folder(root).and_then(|f| f.id.as_deref()) != Some(project_id)
            || thread.meta.fields["archived"] == true
        {
            return Err(CHANGED.into());
        }
        Ok(thread)
    }
}

impl Hub {
    pub(in crate::runtime) async fn project_context(
        &self,
        selected: &str,
        thread_id: &str,
        project_id: &str,
        edit: Option<ProjectEdit>,
    ) -> Result<ProjectContext> {
        if selected != thread_id {
            return Err("Select this conversation first.".into());
        }
        // Only context operations serialize here. File I/O never owns the
        // workspace lock and an editor cannot overwrite another viewer's save.
        let _guard = self.context_writes.lock().await;
        {
            let data = self.data.lock().await;
            data.require_lab(LabFeature::Contexts)?;
            data.context_owner(thread_id, project_id)?;
        }
        let id = project_id.to_owned();
        let (mut context, changed) =
            tokio::task::spawn_blocking(move || documents(&id, &projects::context_dir(&id)?, edit))
                .await??;
        let mut data = self.data.lock().await;
        if changed {
            // Only retire expirable prewarms. Choosing a model pins the
            // connection because its settings live only on the adapter.
            let stale: Vec<_> = data
                .threads
                .values()
                .filter(|t| {
                    t.warm_until.is_some()
                        && t.can_abandon()
                        && data.folder(&t.meta.workspace).and_then(|f| f.id.as_deref())
                            == Some(project_id)
                })
                .map(Thread::id)
                .collect();
            for id in stale {
                data.thread(&id)?.disconnect();
            }
            self.notify();
        }
        let thread = data.context_owner(thread_id, project_id)?;
        context.applied = thread.live.is_some()
            && thread.chat.fields["startingAt"].is_null()
            && thread.project_instructions == Some(Sha256::digest(&context.instructions).into());
        Ok(context)
    }

    pub(in crate::runtime) async fn project_instructions(
        &self,
        thread_id: &str,
        generation: u64,
    ) -> Result<(Option<String>, Option<String>)> {
        let _guard = self.context_writes.lock().await;
        let (id, provider) = {
            let data = self.data.lock().await;
            let thread = data.threads.get(thread_id).ok_or(CHANGED)?;
            let folder = data.folder(&thread.meta.workspace).ok_or(CHANGED)?;
            (folder.id.clone(), thread.meta.provider.clone())
        };
        let checked = id.clone();
        let (instructions, guide) = tokio::task::spawn_blocking(move || -> Result<_> {
            let guide = crate::runtime::unifier::guidance(&provider, checked.as_deref())
                .unwrap_or_else(|_| {
                    tracing::warn!(
                        "Shared contexts are unavailable. Review Context Unifier in Settings."
                    );
                    None
                });
            let Some(checked) = checked else {
                return Ok((None, guide));
            };
            Ok((instructions(&checked)?, guide))
        })
        .await??;
        let mut data = self.data.lock().await;
        let thread = match &id {
            Some(id) => data.context_owner(thread_id, id)?,
            None => data.threads.get(thread_id).ok_or(CHANGED)?,
        };
        if thread.generation != generation {
            return Err(CHANGED.into());
        }
        data.thread(thread_id)?.project_instructions = instructions
            .as_ref()
            .map(|text| Sha256::digest(text).into());
        Ok((instructions, guide))
    }
}

#[cfg(all(test, windows))]
#[test]
fn failed_rules_publication_rolls_back_other_files() {
    use std::os::windows::fs::OpenOptionsExt as _;
    let dir = std::env::temp_dir().join(format!("tuki-context-{}", uuid()));
    fs::create_dir(&dir).unwrap();
    let rules = dir.join(FILES[0]);
    let notes = dir.join(FILES[2]);
    fs::write(&rules, "Initial rules").unwrap();
    fs::write(&notes, "Initial notes").unwrap();
    // Allow readers while preventing replacement of the final file.
    let held = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&rules)
        .unwrap();
    let (before, _) = documents("guide", &dir, None).unwrap();
    let edit = ProjectEdit {
        revision: before.revision.clone(),
        instructions: "Different rules".into(),
        memory: "New file".into(),
        notes: "Different notes".into(),
    };
    assert!(documents("guide", &dir, Some(edit)).is_err());
    drop(held);
    let (after, _) = documents("guide", &dir, None).unwrap();
    assert_eq!(before.revision, after.revision);
    assert!(!dir.join(FILES[1]).exists());
    fs::remove_file(rules).unwrap();
    fs::remove_file(notes).unwrap();
    fs::remove_dir(dir).unwrap();
}
