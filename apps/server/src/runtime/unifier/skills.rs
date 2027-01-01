//! Share whole skill bundles in place. Scan physical sources once, never walk
//! through provider aliases or change the contents of a user's skill folder.
use crate::{
    runtime::{contexts::discovery::local, project_context::regular},
    storage::Result,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};

#[cfg(test)]
mod tests;

pub(super) struct Skill {
    pub name: String,
    pub path: PathBuf,
    pub hash: String,
}

const LIMIT: &str = "A skill folder exceeded the scan limit.";
const UNSAFE: &str = "A skill contains a link, private file or unreadable content.";

fn directory(path: &Path) -> bool {
    local(path)
        && fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
        && dunce::canonicalize(path).is_ok_and(|p| p == path)
}

fn entries(dir: &Path, remaining: &mut usize) -> Result<Vec<PathBuf>> {
    let mut paths = Vec::new();
    for entry in fs::read_dir(dir)? {
        *remaining = remaining.checked_sub(1).ok_or(LIMIT)?;
        paths.push(entry?.path());
    }
    paths.sort_unstable();
    Ok(paths)
}

pub(in crate::runtime) fn private(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    matches!(
        name.as_str(),
        ".git"
            | ".ssh"
            | ".npmrc"
            | ".env"
            | ".claude-plugin"
            | ".codex-plugin"
            | "id_rsa"
            | "id_ed25519"
            | "credentials.json"
            | "secrets.json"
            | "auth.json"
            | "oauth_creds.json"
    ) || (name.starts_with(".env.") && name != ".env.example")
        || name
            .rsplit_once('.')
            .is_some_and(|(_, ext)| matches!(ext, "pem" | "key" | "p12" | "pfx"))
}

#[test]
fn refuse_oauth_files_inside_shared_skills() {
    assert!(private("OAUTH_CREDS.JSON"));
    assert!(!private("settings.example.json"));
}

// Include relative paths and supporting files in the revision shown for review.
// A changed script must invalidate an approval even if SKILL.md did not change.
fn bundle(dir: &Path, remaining: &mut usize, bytes: &mut u64) -> Result<String> {
    let mut digest = Sha256::new();
    let mut pending = vec![dir.to_owned()];
    let mut found = false;
    while let Some(folder) = pending.pop() {
        if !directory(&folder) || folder.strip_prefix(dir)?.components().count() > 16 {
            return Err(UNSAFE.into());
        }
        for path in entries(&folder, remaining)? {
            let name = path.file_name().and_then(|n| n.to_str()).ok_or(UNSAFE)?;
            if private(name) || name.contains([':', '\\']) {
                return Err(UNSAFE.into());
            }
            let relative = path.strip_prefix(dir)?.to_str().ok_or(UNSAFE)?;
            digest.update((relative.len() as u64).to_le_bytes());
            digest.update(relative.as_bytes());
            let meta = fs::symlink_metadata(&path)?;
            if meta.is_dir() {
                digest.update([0]);
                pending.push(path);
                continue;
            }
            if !meta.is_file() || dunce::canonicalize(&path)? != path {
                return Err(UNSAFE.into());
            }
            let file = regular(&path)?.ok_or(UNSAFE)?;
            let size = file.metadata()?.len();
            if size > 16 * 1024 * 1024 {
                return Err(LIMIT.into());
            }
            *bytes = bytes.checked_sub(size).ok_or(LIMIT)?;
            let mut data = Vec::new();
            file.take(size + 1).read_to_end(&mut data)?;
            if data.len() as u64 != size {
                return Err(UNSAFE.into());
            }
            let text = String::from_utf8_lossy(&data);
            if text.contains("tuki_secret_") || text.contains("PRIVATE KEY-----") {
                return Err(UNSAFE.into());
            }
            if relative == "SKILL.md" {
                if text.trim().is_empty() || data.contains(&0) || str::from_utf8(&data).is_err() {
                    return Err(UNSAFE.into());
                }
                found = true;
            }
            digest.update([1]);
            digest.update(size.to_le_bytes());
            digest.update(data);
        }
    }
    if !found {
        return Err(UNSAFE.into());
    }
    Ok(URL_SAFE_NO_PAD.encode(digest.finalize()))
}

pub(super) fn scan(roots: &[PathBuf], warnings: &mut Vec<String>) -> Vec<Skill> {
    let mut sources = Vec::new();
    let mut aliases = Vec::new();
    for root in roots {
        if !directory(root) {
            if !local(root)
                || !matches!(fs::symlink_metadata(root), Err(e) if e.kind() == ErrorKind::NotFound)
            {
                warnings.push(format!(
                    "Skipped a linked or unavailable skill folder: {}",
                    root.display()
                ));
            }
            continue;
        }
        let Ok(paths) = entries(root, &mut 1024) else {
            warnings.push("Could not list a skill root within 1,024 entries.".into());
            continue;
        };
        for path in paths {
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name.starts_with('.')
                || name.eq_ignore_ascii_case("synced")
                || name.eq_ignore_ascii_case("plugins")
            {
                continue;
            }
            if !directory(&path) {
                if fs::symlink_metadata(&path).is_ok_and(|meta| !meta.is_file()) {
                    aliases.push(path);
                }
                continue;
            }
            if fs::symlink_metadata(path.join("SKILL.md")).is_ok() {
                sources.push(path);
            }
        }
    }
    // Each allowed target is itself a direct child of a scanned root. Checking
    // the literal destination avoids following a chain through an arbitrary home.
    sources.sort_unstable();
    sources.dedup();
    if aliases
        .iter()
        .any(|alias| !existing_target(alias).is_ok_and(|p| sources.binary_search(&p).is_ok()))
    {
        warnings.push("Skipped skill links outside the known skill folders.".into());
    }
    let mut skills = Vec::new();
    let mut remaining = 32_768;
    let mut bytes = 128 * 1024 * 1024;
    for path in sources {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.len() > 128
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            || name.ends_with('.')
            || private(name)
            || name.contains("tuki_secret_")
        {
            warnings.push("Skipped a skill with a non-portable name.".into());
            continue;
        }
        match bundle(&path, &mut remaining, &mut bytes) {
            Ok(hash) => skills.push(Skill {
                name: name.to_owned(),
                path,
                hash,
            }),
            Err(_) => warnings.push(format!(
                "Skipped {name}. Check for private files, links or oversized content."
            )),
        }
        if remaining == 0 || bytes == 0 {
            warnings.push("The skill scan reached its file or size limit.".into());
            break;
        }
    }
    skills.sort_by_key(|s| s.name.to_ascii_lowercase());
    if skills
        .windows(2)
        .any(|pair| pair[0].name.eq_ignore_ascii_case(&pair[1].name))
    {
        warnings.push(
            "Different skill folders have the same name. Existing folders stay in place.".into(),
        );
    }
    skills
}

fn destination(target: &Path) -> std::io::Result<PathBuf> {
    #[cfg(windows)]
    {
        junction::get_target(target)
    }
    #[cfg(unix)]
    {
        fs::read_link(target)
    }
}

// Recognize existing relative symlinks without walking through other links.
// Only a literal target match can prove ownership for removal.
pub(super) fn existing_target(path: &Path) -> std::io::Result<PathBuf> {
    let target = destination(path)?;
    if target.is_absolute() {
        return Ok(target);
    }
    let mut dir = path.parent();
    let mut rest = target.as_path();
    while let Ok(next) = rest.strip_prefix(".") {
        rest = next;
    }
    while let Ok(next) = rest.strip_prefix("..") {
        dir = dir.and_then(Path::parent);
        rest = next;
    }
    Ok(dir.ok_or(ErrorKind::InvalidInput)?.join(rest))
}

pub(super) fn linked(target: &Path, source: &Path) -> bool {
    local(target) && local(source) && destination(target).is_ok_and(|p| p == source)
}

pub(super) fn link(source: &Path, target: &Path) -> Result<()> {
    if !local(target) || !directory(source) || !target.parent().is_some_and(directory) {
        return Err("The skill source or destination changed. Review contexts again.".into());
    }
    // Both operations require a new directory entry, including for broken links.
    #[cfg(windows)]
    junction::create(source, target)?;
    #[cfg(unix)]
    std::os::unix::fs::symlink(source, target)?;
    Ok(())
}

pub(super) fn unlink(target: &Path, source: &Path) -> Result<()> {
    if !target.parent().is_some_and(directory) || !linked(target, source) {
        return Err("The skill link changed. Review contexts again.".into());
    }
    // Remove the junction itself, never its contents. A source may be offline.
    #[cfg(windows)]
    fs::remove_dir(target)?;
    #[cfg(unix)]
    fs::remove_file(target)?;
    Ok(())
}
