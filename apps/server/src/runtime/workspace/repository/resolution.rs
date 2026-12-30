use super::super::{LIMIT, files, git, project_context, uuid};
use super::{Digest, Path, PathBuf, Result, Sha256};
use std::{
    fs,
    io::{Read, Write},
};
use tuki_protocol::{ConflictChoice, ConflictPreview};

const CHANGED: &str = "The conflict changed. Refresh and review the file again.";
const LARGE: &str = "The conflict is too large to preview.";
const ENCODING: &str = "This conflict contains non-UTF-8 text.";

fn saved(file: &Path) -> Result<Option<Vec<u8>>> {
    let Some(input) = project_context::regular(file)? else {
        return Ok(None);
    };
    if input.metadata()?.permissions().readonly() {
        return Err("This file is read-only.".into());
    }
    let mut bytes = vec![];
    input.take(LIMIT as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > LIMIT {
        return Err(LARGE.into());
    }
    Ok(Some(bytes))
}

struct Review {
    working: Option<Vec<u8>>,
    current: Option<Entry>,
    incoming: Option<Entry>,
    mode: String,
    version: String,
    oid: String,
}
struct Entry {
    mode: String,
    oid: String,
    bytes: Vec<u8>,
}

impl Review {
    async fn read(root: &Path, path: &str) -> Result<Self> {
        let file = files::location(root, path)?;
        let status = git(
            root,
            &["status", "--porcelain=v2", "-z", "--no-renames", "--", path],
        )
        .await?;
        let record = status.strip_suffix('\0').ok_or(CHANGED)?;
        let parts: Vec<_> = record.splitn(11, ' ').collect();
        let ["u", _, _, _, ours, theirs, mode, _, a, b, name] = parts[..] else {
            return Err(CHANGED.into());
        };
        if name != path {
            return Err(CHANGED.into());
        }
        let side = async |mode: &str, oid: &str| -> Result<Option<Entry>> {
            match mode {
                "000000" => Ok(None),
                "100644" | "100755" => Ok(Some(Entry {
                    bytes: git::bytes(
                        root,
                        &[
                            "--no-lazy-fetch",
                            "--no-replace-objects",
                            "cat-file",
                            "--filters",
                            &format!("--path={path}"),
                            oid,
                        ],
                        None,
                        false,
                    )
                    .await?,
                    mode: mode.into(),
                    oid: oid.into(),
                })),
                _ => Err(CHANGED.into()),
            }
        };
        let working = tokio::task::spawn_blocking(move || saved(&file)).await??;
        if !matches!(
            (mode, working.is_some()),
            ("000000", false) | ("100644" | "100755", true)
        ) {
            return Err(CHANGED.into());
        }
        let mut hash = Sha256::new()
            .chain_update(root.as_os_str().as_encoded_bytes())
            .chain_update([0])
            .chain_update(&status);
        let clean = async {
            let Some(bytes) = &working else {
                return Result::Ok(String::new());
            };
            git::execute(
                root,
                &["hash-object", "--stdin", &format!("--path={path}")],
                Some(bytes),
                false,
            )
            .await
        };
        let (current, incoming, oid) = tokio::try_join!(side(ours, a), side(theirs, b), clean)?;
        hash.update(&oid);
        for bytes in [
            current.as_ref().map(|e| &e.bytes),
            incoming.as_ref().map(|e| &e.bytes),
            working.as_ref(),
        ]
        .into_iter()
        .flatten()
        {
            hash.update((bytes.len() as u64).to_le_bytes());
            hash.update(bytes);
        }
        Ok(Self {
            oid: oid.trim_end().to_owned(),
            working,
            current,
            incoming,
            mode: mode.into(),
            version: files::hex(hash),
        })
    }
}

pub(super) async fn preview(root: &Path, path: String) -> Result<ConflictPreview> {
    let review = Review::read(root, &path).await?;
    let current = review.current.map(|e| e.bytes);
    let incoming = review.incoming.map(|e| e.bytes);
    let versions = [&current, &incoming, &review.working];
    let binary = versions
        .iter()
        .any(|v| v.as_ref().is_some_and(|bytes| bytes.contains(&0)));
    let display = |data: Option<Vec<u8>>| -> Result<Option<String>> {
        let Some(bytes) = data else { return Ok(None) };
        if binary {
            if bytes.len() > LIMIT / 3 {
                return Err(LARGE.into());
            }
            use std::fmt::Write as _;
            let mut hex = String::with_capacity(bytes.len() * 3);
            for (i, byte) in bytes.iter().enumerate() {
                if i > 0 {
                    hex.push(if i % 16 == 0 { '\n' } else { ' ' });
                }
                write!(hex, "{byte:02x}")?;
            }
            return Ok(Some(hex));
        }
        Ok(Some(String::from_utf8(bytes).map_err(|_| ENCODING)?))
    };
    Ok(ConflictPreview {
        path,
        review: review.version,
        binary,
        current: display(current)?,
        incoming: display(incoming)?,
        working: display(review.working)?,
    })
}

// Keep the real index locked from inspection through publication. Git writes
// only to the candidate. Rename it once, after checking the saved file again.
pub(super) struct Index {
    path: PathBuf,
    lock: PathBuf,
    published: bool,
}

impl Drop for Index {
    fn drop(&mut self) {
        if !self.published {
            let _ = fs::remove_file(&self.lock);
        }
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
        let lock = path.with_extension("lock");
        fs::File::create_new(&lock).map_err(
            |_| "The Git index is locked. Wait for other Git operations to finish and refresh.",
        )?;
        Ok(Self {
            path,
            lock,
            published: false,
        })
    }

    fn publish(mut self) -> Result<()> {
        fs::rename(&self.lock, &self.path)?;
        self.published = true;
        Ok(())
    }
}

struct Temporary(PathBuf);
impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn install(
    index: Index,
    file: &Path,
    expected: Option<&[u8]>,
    replacement: Option<(&[u8], &str)>,
) -> Result<()> {
    let sibling = || file.with_file_name(format!(".tuki-{}", uuid()));
    let candidate = sibling();
    let mut writer = fs::File::create_new(&candidate)?;
    let temp = Temporary(candidate);
    if let Some((bytes, _mode)) = replacement {
        writer.write_all(bytes)?;
        #[cfg(unix)]
        if _mode == "100755" {
            use std::os::unix::fs::PermissionsExt;
            let mut permissions = writer.metadata()?.permissions();
            permissions.set_mode(permissions.mode() | ((permissions.mode() & 0o444) >> 2));
            writer.set_permissions(permissions)?;
        }
        writer.sync_all()?;
    }
    drop(writer);
    // Check no-clobber installation and rollback are supported before
    // moving the original, even when the chosen side is a deletion.
    let probe = sibling();
    fs::hard_link(&temp.0, &probe).map_err(
        |_| "This filesystem cannot safely replace the file. Resolve it in an external merge tool.",
    )?;
    fs::remove_file(probe)?;

    let backup = sibling();
    if expected.is_some() {
        fs::rename(file, &backup).map_err(|_| CHANGED)?;
    }
    let mut installed = false;
    let result = (|| -> Result<()> {
        if expected.is_some() && saved(&backup)?.as_deref() != expected {
            return Err(CHANGED.into());
        }
        if replacement.is_some() {
            fs::hard_link(&temp.0, file).map_err(|_| CHANGED)?;
            installed = true;
        } else if file.try_exists()? {
            return Err(CHANGED.into());
        }
        index.publish()
    })();
    drop(temp);
    if result.is_err() {
        // Detach before checking. If an editor saved over our replacement,
        // put that edit back and keep the original alongside it for recovery.
        if installed {
            let displaced = sibling();
            if fs::rename(file, &displaced).is_ok() {
                if saved(&displaced)
                    .is_ok_and(|data| data.as_deref() == replacement.map(|(bytes, _)| bytes))
                    || fs::hard_link(&displaced, file).is_ok()
                {
                    fs::remove_file(displaced)?;
                } else {
                    return Err("The file changed during rollback. Review the .tuki- copies beside it before continuing.".into());
                }
            }
        }
        if expected.is_some() && fs::hard_link(&backup, file).is_err() {
            let name = backup.file_name().unwrap().to_string_lossy();
            return Err(format!("The file changed. Your previous copy is preserved beside it as {name}. Review both files before continuing.").into());
        }
    }
    if expected.is_some() {
        fs::remove_file(backup)?;
    }
    result
}

pub(super) struct Resolution {
    index: Index,
    expected: Option<Vec<u8>>,
    working: bool,
    replacement: Option<Entry>,
}

impl Resolution {
    pub(super) async fn publish(self, root: &Path, path: &str) -> Result<()> {
        let file = files::location(root, path)?;
        tokio::task::spawn_blocking(move || {
            if saved(&file)? != self.expected {
                return Err(CHANGED.into());
            }
            if self.working || (self.expected.is_none() && self.replacement.is_none()) {
                self.index.publish()
            } else {
                if self.replacement.is_some() && self.expected.is_none() {
                    fs::create_dir_all(file.parent().ok_or(CHANGED)?)?;
                }
                install(
                    self.index,
                    &file,
                    self.expected.as_deref(),
                    self.replacement
                        .as_ref()
                        .map(|e| (e.bytes.as_slice(), e.mode.as_str())),
                )
            }
        })
        .await?
    }
}

pub(super) async fn prepare(
    root: &Path,
    path: &str,
    choice: ConflictChoice,
    version: &str,
    index: Index,
) -> Result<Resolution> {
    let review = Review::read(root, path).await?;
    if review.version != version {
        return Err(CHANGED.into());
    }
    let working = matches!(choice, ConflictChoice::Working);
    let selected = match choice {
        ConflictChoice::Current => review.current,
        ConflictChoice::Incoming => review.incoming,
        ConflictChoice::Working => {
            if let Some(bytes) = &review.working {
                let oid = git::execute(
                    root,
                    &["hash-object", "-w", "--stdin", &format!("--path={path}")],
                    Some(bytes),
                    false,
                )
                .await?;
                if oid.trim_end() != review.oid {
                    return Err(CHANGED.into());
                }
                Some(Entry {
                    bytes: Vec::new(),
                    mode: review.mode,
                    oid: review.oid,
                })
            } else {
                None
            }
        }
    };
    tokio::fs::copy(&index.path, &index.lock).await?;
    if let Some(entry) = &selected {
        git::update_index(
            root,
            &index.lock,
            &[
                "update-index",
                "--add",
                "--cacheinfo",
                &entry.mode,
                &entry.oid,
                path,
            ],
        )
        .await?;
    } else {
        git::update_index(
            root,
            &index.lock,
            &["update-index", "--force-remove", "--", path],
        )
        .await?;
    }
    Ok(Resolution {
        index,
        expected: review.working,
        working,
        replacement: if working { None } else { selected },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_index_publication_restores_the_original_or_its_absence() {
        let dir = std::env::temp_dir().join(uuid());
        fs::create_dir(&dir).unwrap();
        let file = dir.join("garden.txt");
        for original in [None, Some("Manual edit")] {
            if let Some(text) = original {
                fs::write(&file, text).unwrap();
            }
            let index = Index {
                path: dir.join("index"),
                lock: dir.join("missing"),
                published: false,
            };
            assert!(
                install(
                    index,
                    &file,
                    original.map(str::as_bytes),
                    Some((b"Incoming", "100644"))
                )
                .is_err()
            );
            assert_eq!(fs::read_to_string(&file).ok().as_deref(), original);
            assert_eq!(
                fs::read_dir(&dir).unwrap().count(),
                usize::from(original.is_some())
            );
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
