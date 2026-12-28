use std::path::Path;
use tuki_protocol::{ProjectFolder, ProjectFolderKind};

pub(crate) const UNAVAILABLE: &str = "This project folder is unavailable. Restore it at its original location or reconnect the drive, then try again.";

pub(crate) async fn available(path: &Path) -> bool {
    path.is_absolute() && tokio::fs::metadata(path).await.is_ok_and(|m| m.is_dir())
}

// Normal Windows paths can trim names or interpret device names and dot
// components. Use the shorter spelling only if it opens the very same folder.
#[cfg(windows)]
pub(crate) fn plain_unc(root: &str) -> Option<String> {
    let rest = root.strip_prefix(r"\\?\UNC\")?;
    let plain = format!(r"\\{rest}");
    if plain.encode_utf16().count() >= 248
        || rest
            .split('\\')
            .any(|s| s.is_empty() || s.ends_with(['.', ' ']) || s.contains(['/', ':']))
        || matches!(rest.split('\\').next()?, "?" | ".")
        || std::fs::canonicalize(&plain).ok()? != std::fs::canonicalize(root).ok()?
    {
        return None;
    }
    Some(plain)
}

pub(crate) async fn project_spelling(root: String) -> Result<String, tokio::task::JoinError> {
    #[cfg(windows)]
    if root.starts_with(r"\\?\UNC\") {
        return tokio::task::spawn_blocking(move || plain_unc(&root).unwrap_or(root)).await;
    }
    Ok(root)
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
