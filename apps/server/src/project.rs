use std::path::Path;
use tuki_protocol::{ProjectFolder, ProjectFolderKind};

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
