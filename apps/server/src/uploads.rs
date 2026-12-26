//! Bounded project files shared by browser uploads and MCP attachments.
use base64::prelude::*;
use std::path::{Component, Path};
use tokio::io::AsyncReadExt;

pub(crate) async fn project_path(root: &Path, path: &str) -> Result<std::path::PathBuf, String> {
    const DENIED: &str =
        "Choose a non-hidden project file up to 2 MiB. Some sensitive filenames are blocked.";
    fn permitted(path: &Path) -> bool {
        path.components().all(|part| {
            let Component::Normal(name) = part else {
                return false;
            };
            let lower = name.to_string_lossy().to_lowercase();
            !lower.starts_with('.')
                && !matches!(
                    lower.as_str(),
                    "running.json" | "agents.json" | "acp-proxy-chains.json"
                )
                && !lower.starts_with("tuki.sqlite3")
                && !lower.starts_with("phones.sqlite3")
                && !lower.contains(':')
                && !lower.contains("credential")
                && !lower.contains("secret")
                && !lower.starts_with("id_rsa")
                && !lower.starts_with("id_ed25519")
                && ![".pem", ".key", ".pfx", ".p12"]
                    .iter()
                    .any(|ext| lower.ends_with(ext))
        })
    }
    let path = Path::new(path);
    if !permitted(path) {
        return Err(DENIED.into());
    }
    let root = tokio::fs::canonicalize(root).await.map_err(|_| DENIED)?;
    let file = tokio::fs::canonicalize(root.join(path))
        .await
        .map_err(|_| DENIED)?;
    let relative = file.strip_prefix(&root).map_err(|_| DENIED)?;
    // Profiles can be nested inside a project. Canonicalize both paths so
    // aliases of a profile cannot be used for browser or cross-thread uploads.
    if let Some(profile) = &crate::paths::get().data {
        let profile = tokio::fs::canonicalize(profile).await.map_err(|_| DENIED)?;
        if profile != root && profile.starts_with(&root) && file.starts_with(profile) {
            return Err(DENIED.into());
        }
    }
    if !permitted(relative) {
        return Err(DENIED.into());
    }
    Ok(file)
}

pub(crate) async fn upload(root: &Path, path: &str) -> Result<(String, String), String> {
    const LIMIT: u64 = 2 * 1024 * 1024;
    const DENIED: &str =
        "Choose a non-hidden project file up to 2 MiB. Some sensitive filenames are blocked.";
    let file = project_path(root, path).await?;
    let name = file
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(DENIED)?;
    let meta = tokio::fs::metadata(&file).await.map_err(|_| DENIED)?;
    if !meta.is_file() || meta.len() > LIMIT {
        return Err(DENIED.into());
    }
    let mut bytes = Vec::new();
    tokio::fs::File::open(&file)
        .await
        .map_err(|_| DENIED)?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| DENIED)?;
    if bytes.len() as u64 > LIMIT {
        return Err(DENIED.into());
    }
    Ok((name.to_owned(), BASE64_STANDARD.encode(bytes)))
}
