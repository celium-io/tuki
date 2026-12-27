use std::path::Path;
use tuki_protocol::{ProjectFolder, ProjectFolderKind};

pub(crate) const UNAVAILABLE: &str = "This project folder is unavailable. Restore it at its original location or reconnect the drive, then try again.";

pub(crate) async fn available(path: &Path) -> bool {
    path.is_absolute() && tokio::fs::metadata(path).await.is_ok_and(|m| m.is_dir())
}

pub(crate) fn external_folder(root: String) -> ProjectFolder {
    let name = Path::new(&root)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&root)
        .to_owned();
    ProjectFolder {
        id: Some(uuid::Uuid::new_v4().to_string()),
        name,
        root,
        primary: true,
        kind: ProjectFolderKind::External,
    }
}
