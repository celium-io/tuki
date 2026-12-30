use super::{
    Digest, FileRevision, GitAction, Hub, Path, PathBuf, Result, Sha256, Viewer, changes,
    check_workspace, git, project_context, relative, repository,
};
use std::{fs, io::Read};
use tuki_protocol::{FileAction, RepositoryTarget};

const CHANGED: &str = "The file changed. Refresh and review it again.";

pub(super) fn location(root: &Path, path: &str) -> Result<PathBuf> {
    let file = root.join(relative(path)?.components().collect::<PathBuf>());
    if path.split('/').any(|name| {
        name.is_empty()
            || name == "."
            || name.ends_with(['.', ' '])
            || name.chars().any(char::is_control)
    }) {
        return Err("Choose a file inside the project.".into());
    }
    // checkout-index can recreate missing parent directories after a tracked deletion.
    let mut parent = file.parent().ok_or(CHANGED)?;
    loop {
        match parent.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && parent != root => {
                parent = parent.parent().ok_or(CHANGED)?;
            }
            Ok(meta) if meta.is_dir() && parent.canonicalize()? == parent => break,
            _ => return Err("Choose an unlinked project folder.".into()),
        }
    }
    Ok(file)
}

pub(super) fn hex(hash: Sha256) -> String {
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}
fn version(path: &Path) -> Result<String> {
    fingerprint(path)?
        .map(|(stamp, _)| stamp)
        .ok_or_else(|| CHANGED.into())
}

pub(super) fn fingerprint(path: &Path) -> Result<Option<(String, bool)>> {
    let Some(mut file) = project_context::regular(path)? else {
        return Ok(None);
    };
    let metadata = file.metadata()?;
    if metadata.len() > 128 * 1024 * 1024 {
        return Err("Review files larger than 128 MiB in your file manager.".into());
    }
    if metadata.permissions().readonly() {
        return Err("This file is read-only.".into());
    }
    let mut hash = Sha256::new();
    hash.update(path.as_os_str().as_encoded_bytes());
    let mut buf = [0; 16384];
    let mut prefix = 8000;
    let mut binary = false;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        binary |= buf[..n.min(prefix)].contains(&0);
        prefix = prefix.saturating_sub(n);
        hash.update(&buf[..n]);
    }
    Ok(Some((hex(hash), binary)))
}

// A case-sensitive volume can contain distinct files with the same folded name.
fn case_alias(file: &Path, dest: &Path) -> Result<bool> {
    if file.parent() != dest.parent() || !file.as_os_str().eq_ignore_ascii_case(dest.as_os_str()) {
        return Ok(false);
    }
    let Some(existing) = project_context::regular(dest)? else {
        return Ok(false);
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        let a = file.symlink_metadata()?;
        let b = existing.metadata()?;
        Ok(a.dev() == b.dev() && a.ino() == b.ino())
    }
    #[cfg(windows)]
    {
        let source = project_context::regular(file)?.ok_or(CHANGED)?;
        let a = winapi_util::file::information(&source)?;
        let b = winapi_util::file::information(&existing)?;
        Ok(
            a.volume_serial_number() == b.volume_serial_number()
                && a.file_index() == b.file_index(),
        )
    }
}

fn recycle(file: &Path) -> Result<()> {
    trash::delete(dunce::simplified(file)).map_err(|_| {
        "Could not move this file to the system Trash. Check the folder and Trash availability."
    })?;
    Ok(())
}

pub(in crate::runtime) async fn file_action(
    hub: &Hub,
    viewer: &mut Viewer,
    project: &str,
    action: FileAction,
) -> Result<Option<String>> {
    hub.data.lock().await.check(project)?;
    let root = tokio::fs::canonicalize(project).await?;
    check_workspace(hub, &viewer.selected, project, &root).await?;
    let path = match &action {
        FileAction::CreateFolder { path }
        | FileAction::Create { path }
        | FileAction::Review { path }
        | FileAction::Rename { path, .. }
        | FileAction::Delete { path, .. } => path,
    };
    let file = location(&root, path)?;
    let guard = repository::lock_path(file.clone()).await;
    check_workspace(hub, &viewer.selected, project, &root).await?;
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        let exists = "This file already exists or cannot be created.";
        match action {
            FileAction::CreateFolder { path } => {
                fs::create_dir(location(&root, &path)?)
                    .map_err(|_| "Choose a new folder name in an existing folder.")?;
            }
            FileAction::Create { path } => {
                fs::File::create_new(location(&root, &path)?).map_err(|_| exists)?;
            }
            FileAction::Review { .. } => return Ok(Some(version(&file)?)),
            FileAction::Rename {
                path,
                to,
                version: expected,
            } => {
                let dest = location(&root, &to)?;
                if location(&root, &path)? != file || version(&file)? != expected {
                    return Err(CHANGED.into());
                }
                if dest == file {
                    return Err("Choose a different file name.".into());
                }
                if case_alias(&file, &dest)? {
                    fs::rename(file, dest).map_err(|_| exists)?;
                    return Ok(None);
                }
                // A hard link reserves the new name without replacing a concurrent creation.
                fs::hard_link(&file, &dest).map_err(|_| exists)?;
                fs::remove_file(&file)
                    .map_err(|_| "Both names exist. Review the folder before retrying.")?;
            }
            FileAction::Delete {
                path,
                version: expected,
            } => {
                if location(&root, &path)? != file || version(&file)? != expected {
                    return Err(CHANGED.into());
                }
                recycle(&file)?;
            }
        }
        Ok(None)
    })
    .await?
}

pub(super) async fn discard(
    hub: &Hub,
    project: &str,
    target: Option<&RepositoryTarget>,
    root: &Path,
    action: GitAction,
) -> Result<Option<tuki_protocol::DiscardReview>> {
    let (path, expected) = match action {
        GitAction::ReviewDiscard { path } => (path, None),
        GitAction::Discard { path, version } => (path, Some(version)),
        _ => unreachable!(),
    };
    let file = location(root, &path)?;
    let guard = repository::lock_path(file.clone()).await;
    let page = changes(root, None).await?;
    let row = page
        .changes
        .iter()
        .find(|r| r.path == path && r.revision != FileRevision::Staged && r.status != "U")
        .ok_or(CHANGED)?;
    let tracked = row.revision == FileRevision::Working;
    let index = git(root, &["ls-files", "--stage", "-z", "--", &path]).await?;
    if tracked && !index.starts_with("100") {
        return Err("Only regular working files can be restored.".into());
    }
    let deleted = row.status == "D";
    let fingerprint = Sha256::new()
        .chain_update(root.as_os_str().as_encoded_bytes())
        .chain_update(&path)
        .chain_update(&page.branch)
        .chain_update(index)
        .chain_update(&row.status);
    hub.data.lock().await.check_target(project, target)?;
    let parent = root.to_owned();
    let relative = path.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<_> {
        let _guard = guard;
        let file = location(&parent, &relative)?;
        let contents = if deleted && !file.try_exists()? {
            String::new()
        } else {
            version(&file)?
        };
        let current = hex(fingerprint.chain_update(contents));
        let Some(expected) = expected else {
            return Ok(Some(tuki_protocol::DiscardReview {
                version: current,
                tracked,
                deleted,
            }));
        };
        if expected != current {
            return Err(CHANGED.into());
        }
        if !deleted {
            recycle(&file)?
        }
        Ok(None)
    })
    .await??;
    if let Some(review) = result {
        return Ok(Some(review));
    }
    if tracked {
        git(root, &["checkout-index", "--", &path]).await.map_err(|_| {
            "Git could not restore the staged file. Check the folder and recover any discarded copy from Trash."
        })?;
    }
    Ok(None)
}
