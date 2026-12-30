use super::{
    Digest, FileChange, FileRevision, HashMap, Path, PathBuf, Result, Sha256, files, git, uuid,
};
use std::fs;

const STALE: &str = "The file changed. Refresh and review the changes before staging.";

fn version(path: &str, before: &str, after: &str) -> String {
    files::hex(
        Sha256::new()
            .chain_update(path)
            .chain_update([0])
            .chain_update(before)
            .chain_update([0])
            .chain_update(after),
    )
}

// Entries are "mode object" pairs. Keep only the requested paths in memory.
// A directory replacement or a case alias must not stage any extra paths.
#[derive(Default)]
struct Entries {
    selected: HashMap<String, String>,
    others: Sha256,
}

async fn entries(
    root: &Path,
    index: Option<&Path>,
    paths: &std::collections::HashSet<&str>,
) -> Result<Entries> {
    let mut result = Entries::default();
    let mut valid = true;
    let listed = git::ls_files_in(root, &["ls-files", "--stage", "-z"], index, |record| {
        if let Ok(line) = std::str::from_utf8(record)
            && let Some((entry, path)) = line.split_once('\t')
            && paths.contains(path)
        {
            if let Some(blob) = entry.strip_suffix(" 0") {
                result.selected.insert(path.into(), blob.into());
            } else {
                valid = false;
            }
        } else if index.is_some() {
            result.others.update(record);
            result.others.update([0]);
        }
    })
    .await?;
    if !listed || !valid {
        return Err(STALE.into());
    }
    Ok(result)
}

async fn file_mode(root: &Path) -> Result<bool> {
    Ok(git(
        root,
        &["config", "--type=bool", "--default=true", "core.filemode"],
    )
    .await?
    .trim()
        == "true")
}

fn mode(root: &Path, path: &str, trust_mode: bool, base: &str) -> Option<&'static str> {
    let file = files::location(root, path).ok()?;
    let meta = file.symlink_metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    #[cfg(unix)]
    let executable = {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o100 != 0
    };
    #[cfg(not(unix))]
    let executable = false;
    let executable = if trust_mode {
        executable
    } else {
        base.starts_with("100755 ")
    };
    Some(if executable { "100755" } else { "100644" })
}

#[derive(Clone, Copy)]
pub(super) enum Scope<'a> {
    All,
    One(&'a str),
}

// Git reads quoted paths relative to the checkout root. Keep summary and
// read-only queries free of content reads. No patches or objects are written.
pub(super) async fn versions(
    root: &Path,
    rows: &[FileChange],
    prefix: &str,
    scope: Scope<'_>,
) -> Result<HashMap<String, String>> {
    let paths: std::collections::HashSet<_> = rows
        .iter()
        .filter(|r| {
            r.revision != FileRevision::Staged
                && r.status != "U"
                && match scope {
                    Scope::All => true,
                    Scope::One(path) => r.path == path,
                }
        })
        .map(|r| r.path.as_str())
        .collect();
    if paths.is_empty() {
        return Ok(HashMap::new());
    }
    let (before, trust_mode) = tokio::try_join!(entries(root, None, &paths), file_mode(root))?;
    let mut versions = HashMap::new();
    let mut pending = vec![];
    for row in rows
        .iter()
        .filter(|r| r.revision != FileRevision::Staged && paths.contains(r.path.as_str()))
    {
        let base = before.selected.get(&row.path).cloned().unwrap_or_default();
        if row.status == "D" {
            versions.insert(row.path.clone(), version(&row.path, &base, ""));
        } else {
            pending.push((row.path.clone(), base));
        }
    }
    let folder = root.to_owned();
    let prefix = prefix.to_owned();
    let (input, files) = tokio::task::spawn_blocking(move || -> Result<_> {
        let mut input = String::new();
        let mut files = vec![];
        for (path, base) in pending {
            if let Some(mode) = mode(&folder, &path, trust_mode, &base) {
                input.push_str(&serde_json::to_string(&format!("{prefix}{path}"))?);
                input.push('\n');
                files.push((path, base, mode));
            }
        }
        Ok((input, files))
    })
    .await??;
    if !files.is_empty() {
        let output = git::execute(
            root,
            &["hash-object", "--stdin-paths"],
            Some(input.as_bytes()),
            false,
        )
        .await?;
        let mut ids = output.lines();
        for (path, base, mode) in files {
            let oid = ids.next().ok_or(STALE)?;
            let token = version(&path, &base, &format!("{mode} {oid}"));
            versions.insert(path, token);
        }
        if ids.next().is_some() {
            return Err(STALE.into());
        }
    }
    Ok(versions)
}

pub(super) async fn blob(root: &Path, path: &str, bytes: &[u8]) -> Result<String> {
    let oid = git::execute(
        root,
        &["hash-object", "--stdin", &format!("--path={path}")],
        Some(bytes),
        false,
    )
    .await?;
    Ok(oid.trim_end().into())
}

pub(super) async fn untracked(root: &Path, path: &str, bytes: &[u8]) -> Result<Option<String>> {
    let Some(mode) = mode(root, path, file_mode(root).await?, "") else {
        return Ok(None);
    };
    let oid = blob(root, path, bytes).await?;
    Ok(Some(version(path, "", &format!("{mode} {oid}"))))
}

// Use the full preimage and postimage from the rendered patch. A mode-only
// patch omits the ID and retains the indexed blob on both sides.
pub(super) async fn working(root: &Path, path: &str, patch: &str) -> Option<String> {
    let mut old = None;
    let mut new = None;
    let mut ids = None;
    for line in patch.lines().take_while(|line| !line.starts_with("@@")) {
        if let Some(rest) = line.strip_prefix("index ") {
            let mut fields = rest.split_whitespace();
            ids = Some(fields.next()?.split_once("..")?);
            if let Some(mode) = fields.next() {
                old = Some(mode);
                new = Some(mode);
            }
        } else if let Some(mode) = line
            .strip_prefix("old mode ")
            .or_else(|| line.strip_prefix("deleted file mode "))
        {
            old = Some(mode);
        } else if let Some(mode) = line
            .strip_prefix("new mode ")
            .or_else(|| line.strip_prefix("new file mode "))
        {
            new = Some(mode);
        }
    }
    let unchanged;
    let (from, to) = if let Some(ids) = ids {
        ids
    } else {
        old?;
        new?;
        unchanged = git(root, &["rev-parse", "--verify", &format!(":./{path}")])
            .await
            .ok()?;
        (unchanged.trim(), unchanged.trim())
    };
    let before = old.map(|mode| format!("{mode} {from}")).unwrap_or_default();
    let after = new.map(|mode| format!("{mode} {to}")).unwrap_or_default();
    Some(version(path, &before, &after))
}

pub(super) struct Index {
    path: PathBuf,
    lock: PathBuf,
    candidate: PathBuf,
}
impl Drop for Index {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.candidate.with_extension("lock"));
        let _ = fs::remove_file(&self.candidate);
        let _ = fs::remove_file(&self.lock);
    }
}
impl Index {
    pub(super) async fn lock(root: &Path) -> Result<Self> {
        let path = git(
            root,
            &["rev-parse", "--path-format=absolute", "--git-path", "index"],
        )
        .await?;
        let path = PathBuf::from(path.trim_end_matches(['\r', '\n']));
        Self::reserve(path)
    }

    pub(super) fn reserve(path: PathBuf) -> Result<Self> {
        let lock = path.with_extension("lock");
        fs::File::create_new(&lock).map_err(
            |_| "The Git index is locked. Wait for other Git operations to finish and refresh.",
        )?;
        Ok(Self {
            candidate: path.with_file_name(format!("tuki-index-{}", uuid())),
            path,
            lock,
        })
    }

    async fn copy(self, allow_new: bool) -> Result<Self> {
        tokio::task::spawn_blocking(move || -> Result<Self> {
            if !allow_new || self.path.try_exists()? {
                fs::copy(&self.path, &self.candidate)?;
            }
            Ok(self)
        })
        .await?
    }

    pub(super) async fn update(self, root: &Path, args: &[&str]) -> Result<Self> {
        // Losing the reviewed conflict index must never create a one-file index.
        let index = self.copy(false).await?;
        git::write_index(root, &index.candidate, args, None).await?;
        Ok(index)
    }

    pub(super) async fn prepare(
        self,
        root: &Path,
        paths: &[String],
        versions: &[String],
        changes: &[FileChange],
    ) -> Result<Self> {
        if paths.len() != versions.len()
            || !changes
                .iter()
                .filter_map(|row| row.version.as_ref())
                .eq(versions)
        {
            return Err(STALE.into());
        }
        let index = self.copy(true).await?;
        let mut input = vec![];
        for path in paths {
            input.extend_from_slice(path.as_bytes());
            input.push(0);
        }
        let selected = paths.iter().map(String::as_str).collect();
        let before = entries(root, Some(&index.path), &selected).await?;
        git::write_index(
            root,
            &index.candidate,
            &["add", "--pathspec-from-file=-", "--pathspec-file-nul"],
            Some(&input),
        )
        .await?;
        let after = entries(root, Some(&index.candidate), &selected).await?;
        if before.others.finalize() != after.others.finalize() {
            return Err(STALE.into());
        }
        for (path, expected) in paths.iter().zip(versions) {
            let old = before.selected.get(path).map_or("", String::as_str);
            let new = after.selected.get(path).map_or("", String::as_str);
            if version(path, old, new) != *expected {
                return Err(STALE.into());
            }
        }
        Ok(index)
    }

    pub(super) fn publish(self) -> Result<()> {
        fs::rename(&self.candidate, &self.path)?;
        Ok(())
    }
}
