//! Replace only the regular text file the viewer actually read. Serialization
//! is per canonical path, so two Tuki viewers cannot both save the same base.
use super::{
    Hub, LIMIT, Result, Viewer, check_workspace, checked, project_context, relative, repository,
    uuid,
};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};

const CHANGED: &str = "The file changed. Reopen it before saving.";
const INVALID: &str = "Choose an existing, unlinked UTF-8 text file up to 2 MiB.";

pub(in crate::runtime) async fn save_document(
    hub: &Hub,
    viewer: &mut Viewer,
    project: String,
    path: String,
    expected: String,
    text: String,
) -> Result<()> {
    if [&expected, &text]
        .iter()
        .any(|s| s.len() > LIMIT || s.contains('\0'))
    {
        return Err(INVALID.into());
    }
    // Validate the registered root before doing any filesystem I/O.
    hub.data.lock().await.check(&project)?;
    let root = tokio::fs::canonicalize(&project).await?;
    let target = root.join(relative(&path)?);
    let guard = repository::lock_path(target.clone()).await;
    check_workspace(hub, &viewer.selected, &project, &root).await?;
    viewer.check_connected()?;
    let grant = viewer.role.phone().cloned();
    replace(root, path, expected, text, guard, grant).await
}

pub(super) async fn replace(
    root: std::path::PathBuf,
    path: String,
    expected: String,
    text: String,
    guard: tokio::sync::OwnedMutexGuard<()>,
    grant: Option<super::phones::Grant>,
) -> Result<()> {
    let target = root.join(relative(&path)?);
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        let verify = || -> Result<fs::Permissions> {
            if checked(&root, &path)? != target {
                return Err(INVALID.into());
            }
            let file = project_context::regular(&target)
                .map_err(|_| INVALID)?
                .ok_or(CHANGED)?;
            let permissions = file.metadata()?.permissions();
            if permissions.readonly() {
                return Err("This file is read-only.".into());
            }
            let mut bytes = Vec::new();
            file.take(LIMIT as u64 + 1).read_to_end(&mut bytes)?;
            if bytes != expected.as_bytes() {
                return Err(CHANGED.into());
            }
            Ok(permissions)
        };
        let original = verify()?;
        let temp = target.with_file_name(format!(".{}.partial", uuid()));
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        let mut output = options.open(&temp)?;
        let publish = || -> Result<()> {
            output.write_all(text.as_bytes())?;
            output.set_permissions(original)?;
            output.sync_all()?;
            drop(output);
            // Re-read after the slow write so an external edit wins.
            verify()?;
            if let Some(grant) = &grant {
                grant.check()?;
            }
            fs::rename(&temp, &target)?;
            Ok(())
        };
        let result = publish();
        if result.is_err() {
            let _ = fs::remove_file(&temp);
        }
        result
    })
    .await?
}
