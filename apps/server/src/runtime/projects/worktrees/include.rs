//! Only Git can establish both ignore status and inclusion. No path in the
//! repository file is ever treated as a filesystem path or a Git pathspec.
use super::{Path, Result, workspace};
use crate::runtime::projects::project_context::regular;
use std::{
    collections::BTreeSet,
    fs,
    io::{ErrorKind, Read, Write},
};

const LIMIT: u64 = 32 * 1024 * 1024;
const CHANGED: &str = "The local files changed. Review the worktree again.";
const INVALID: &str = "Use repository-relative patterns in .worktreeinclude.";
const LARGE: &str = "Select at most 128 files and 32 MiB in .worktreeinclude.";

pub(super) fn directory(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.is_dir() && !meta.is_symlink()
}

fn patterns(root: &Path) -> Result<String> {
    let path = root.join(".worktreeinclude");
    if fs::symlink_metadata(&path).is_ok_and(|m| m.is_symlink()) {
        return Ok(String::new());
    }
    let Some(file) = regular(&path)? else {
        return Ok(String::new());
    };
    let mut text = String::new();
    file.take(8193).read_to_string(&mut text)?;
    if text.len() > 8192 || text.lines().count() > 128 {
        return Err("Shorten .worktreeinclude to 128 lines and 8 KiB.".into());
    }
    for line in text.lines().filter(|s| !s.starts_with('#')) {
        let pattern = line.strip_prefix('!').unwrap_or(line);
        if pattern.contains(['\0', ':'])
            || pattern.starts_with("//")
            || pattern.starts_with('\\')
            || pattern
                .split(['/', '\\'])
                .any(|s| s == ".." || s.eq_ignore_ascii_case(".git"))
        {
            return Err(INVALID.into());
        }
    }
    Ok(text)
}

fn safe_parent(root: &Path, name: &str) -> bool {
    if name.contains(['\\', ':'])
        || name.contains(char::is_control)
        || name.split('/').any(|part| {
            part.is_empty()
                || part == "."
                || part == ".."
                || part.eq_ignore_ascii_case(".git")
                || part.ends_with([' ', '.'])
        })
    {
        return false;
    }
    let mut path = root.to_owned();
    if !directory(root) {
        return false;
    }
    for part in name.split('/').take(name.matches('/').count()) {
        path.push(part);
        if !directory(&path) || fs::symlink_metadata(path.join(".git")).is_ok() {
            return false;
        }
    }
    true
}

pub(super) async fn plan(root: &Path) -> Result<(String, Vec<String>)> {
    let path = root.to_owned();
    let text = tokio::task::spawn_blocking(move || patterns(&path)).await??;
    let rules: Vec<_> = text
        .lines()
        .filter(|s| !s.is_empty() && !s.starts_with('#'))
        .map(|s| format!("--exclude={s}"))
        .collect();
    if rules.is_empty() {
        return Ok((text, vec![]));
    }
    let mut args = vec!["ls-files", "-z", "--others", "--ignored"];
    args.extend(rules.iter().map(String::as_str));
    let mut candidates = BTreeSet::new();
    let mut overflow = false;
    if !workspace::ls_files(root, &args, |name| {
        if candidates.len() >= 4096 {
            overflow = true;
        } else if let Ok(name) = std::str::from_utf8(name) {
            candidates.insert(name.to_owned());
        }
    })
    .await?
        || overflow
    {
        return Err(LARGE.into());
    }
    let mut names = Vec::new();
    if !workspace::ls_files(
        root,
        &[
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
        ],
        |bytes| {
            if let Ok(name) = std::str::from_utf8(bytes)
                && candidates.contains(name)
            {
                names.push(name.to_owned());
            }
        },
    )
    .await?
    {
        return Err(CHANGED.into());
    }
    let root = root.to_owned();
    tokio::task::spawn_blocking(move || {
        let mut files = vec![];
        let mut size = 0u64;
        for name in names {
            if !safe_parent(&root, &name) {
                continue;
            }
            let Ok(Some(file)) = regular(&root.join(&name)) else {
                continue;
            };
            size = size.saturating_add(file.metadata()?.len());
            if size > LIMIT || files.len() >= 128 {
                return Err(LARGE.into());
            }
            files.push(name);
        }
        Ok((text, files))
    })
    .await?
}

// Pin both parents for the entire operation. Replacing a component between
// the review and open must not redirect either side of a copy.
#[cfg(unix)]
fn open_file(root: &Path, name: &str, create: bool) -> Result<fs::File> {
    use rustix::fs::{Mode, OFlags, mkdirat, open, openat};
    use std::os::unix::fs::MetadataExt;
    let dirs = OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::RDONLY;
    let mut parent = open(root, dirs, Mode::empty())?;
    let mut parts = name.split('/').peekable();
    while let Some(part) = parts.next() {
        if parts.peek().is_none() {
            let access = if create {
                OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY
            } else {
                OFlags::RDONLY | OFlags::NONBLOCK
            };
            let file = fs::File::from(
                openat(
                    &parent,
                    part,
                    access | OFlags::CLOEXEC | OFlags::NOFOLLOW,
                    Mode::from_raw_mode(0o600),
                )
                .map_err(std::io::Error::from)?,
            );
            let meta = file.metadata()?;
            if meta.nlink() != 1 || !meta.is_file() {
                return Err(CHANGED.into());
            }
            return Ok(file);
        }
        if create
            && let Err(e) = mkdirat(&parent, part, Mode::from_raw_mode(0o700))
            && e != rustix::io::Errno::EXIST
        {
            return Err(e.into());
        }
        parent = openat(&parent, part, dirs, Mode::empty())?;
        if rustix::fs::statat(&parent, ".git", rustix::fs::AtFlags::SYMLINK_NOFOLLOW).is_ok() {
            return Err(CHANGED.into());
        }
    }
    Err(CHANGED.into())
}

#[cfg(windows)]
fn open_file(root: &Path, name: &str, create: bool) -> Result<fs::File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    let mut pinned = vec![];
    let mut path = root.to_owned();
    for part in std::iter::once("").chain(name.split('/').take(name.matches('/').count())) {
        if !part.is_empty() {
            path.push(part);
            if create
                && let Err(e) = fs::create_dir(&path)
                && e.kind() != ErrorKind::AlreadyExists
            {
                return Err(e.into());
            }
        }
        // FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT.
        // Omit FILE_SHARE_DELETE to stop directory renames while opening.
        let dir = fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .custom_flags(0x0220_0000)
            .open(&path)?;
        let meta = dir.metadata()?;
        if !meta.is_dir()
            || meta.file_attributes() & 0x400 != 0
            || !part.is_empty() && path.join(".git").symlink_metadata().is_ok()
        {
            return Err(CHANGED.into());
        }
        pinned.push(dir);
    }
    let file = root.join(name);
    if create {
        Ok(fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(file)?)
    } else {
        regular(&file)?.ok_or_else(|| CHANGED.into())
    }
}

pub(super) fn copy(root: &Path, target: &Path, files: &[String]) -> Result<()> {
    let mut remaining = LIMIT;
    for name in files {
        if !safe_parent(root, name) {
            continue;
        }
        let input = open_file(root, name, false)?;
        let mut bytes = Vec::new();
        input.take(remaining + 1).read_to_end(&mut bytes)?;
        remaining = remaining.checked_sub(bytes.len() as u64).ok_or(LARGE)?;
        match open_file(target, name, true) {
            Ok(mut output) => output.write_all(&bytes)?,
            Err(error)
                if error
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == ErrorKind::AlreadyExists) =>
            {
                continue;
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn existing_targets_and_linked_sources_are_never_replaced() {
        let dir = std::env::temp_dir().join(super::super::uuid());
        let source = dir.join("source");
        let target = dir.join("target");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir(&target).unwrap();
        fs::write(source.join(".env"), "local").unwrap();
        fs::write(target.join(".env"), "keep").unwrap();
        copy(&source, &target, &[".env".into()]).unwrap();
        assert_eq!(fs::read_to_string(target.join(".env")).unwrap(), "keep");
        fs::hard_link(source.join(".env"), source.join("alias")).unwrap();
        assert!(copy(&source, &target, &["alias".into()]).is_err());
        assert!(!target.join("alias").exists());
        for invalid in [
            "../escape",
            "/outside",
            "a/.git/config",
            "file:stream",
            "a/../other",
        ] {
            assert!(!safe_parent(&source, invalid));
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
