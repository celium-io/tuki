//! Offline updates touch only the packaged CLI. The host holds a shared lock
//! for its lifetime, independent of which data directory it serves.
use anyhow::{Context, Result, ensure};
use semver::Version;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Cursor, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;
use zip::ZipArchive;

#[derive(clap::Args)]
pub struct Options {
    /// Local CLI release ZIP for this platform.
    #[arg(required_unless_present = "recover", requires = "sha256")]
    archive: Option<PathBuf>,
    /// Expected SHA-256 from a trusted release channel.
    #[arg(long, requires = "archive")]
    sha256: Option<String>,
    /// Restore the previous CLI after an interrupted update.
    #[arg(long, conflicts_with_all = ["archive", "sha256"])]
    recover: bool,
}

const MANIFEST: &str = "tuki-cli.json";
const LOCK: &str = "tuki-cli.lock";
const JOURNAL: &str = ".tuki-update";
const EXTRACTING: &str = ".extracting";
const CLI: &str = if cfg!(windows) { "tuki.exe" } else { "tuki" };
const CONTENT: [&str; 6] = ["server", "runtime", "web", "LICENSE", MANIFEST, CLI];

fn install_dir() -> Result<PathBuf> {
    let executable = std::env::current_exe()?;
    Ok(executable
        .parent()
        .context("Missing CLI directory")?
        .to_owned())
}

pub fn running_lock() -> Result<Option<File>> {
    let dir = install_dir()?;
    host_lock(&dir)
}

fn host_lock(dir: &Path) -> Result<Option<File>> {
    if !dir.join(LOCK).try_exists()?
        && !dir.join(MANIFEST).try_exists()?
        && !dir.join(JOURNAL).try_exists()?
    {
        return Ok(None);
    }
    let lock = File::open(dir.join(LOCK))?;
    lock.try_lock_shared().context("An update is in progress")?;
    check_idle(dir)?;
    Ok(Some(lock))
}

fn check_idle(dir: &Path) -> Result<()> {
    ensure!(
        !present(&dir.join(JOURNAL), false)?,
        "Interrupted update. Run tuki update --recover first"
    );
    if let Some(parent) = dir.parent()
        && dir
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|name| name.starts_with("previous-") || name.starts_with(".stage-"))
        && present(&parent.join(JOURNAL), false)?
    {
        let pending = Transaction::load(parent)?;
        ensure!(
            dir != pending.backup && dir != pending.stage,
            "Interrupted update. Run tuki update --recover first"
        );
    }
    Ok(())
}

// Do not follow links (including Windows junctions) when replaying moves.
fn present(path: &Path, directory: bool) -> Result<bool> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(value) => value,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(err.into()),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        ensure!(
            metadata.file_attributes() & 0x400 == 0,
            "Unexpected reparse point"
        );
    }
    ensure!(
        if directory {
            metadata.is_dir()
        } else {
            metadata.is_file()
        },
        "Unexpected file type: {}",
        path.display()
    );
    Ok(true)
}

fn version(root: &Path) -> Result<Version> {
    let info: Value = serde_json::from_reader(File::open(root.join(MANIFEST))?)?;
    let platform = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        os => os,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        arch => arch,
    };
    ensure!(
        info["platform"] == platform && info["arch"] == arch,
        "Wrong CLI platform or architecture"
    );
    let suffix = std::env::consts::EXE_SUFFIX;
    for path in [
        CLI,
        "web/host.ts",
        "web/dist/index.html",
        "runtime/LICENSE",
        "runtime/node_modules/npm/bin/npm-cli.js",
        "LICENSE",
        LOCK,
    ]
    .map(String::from)
    .into_iter()
    .chain([
        format!("server/tuki-server{suffix}"),
        format!("runtime/node{suffix}"),
    ]) {
        ensure!(root.join(&path).is_file(), "Missing CLI component: {path}");
    }
    Ok(Version::parse(
        info["version"].as_str().context("Missing CLI version")?,
    )?)
}

fn unpack(options: &Options, stage: &Path) -> Result<()> {
    // Use the exact bytes we hash, even if the input path changes afterwards.
    let limit = 512 * 1024 * 1024;
    let mut bytes = Vec::new();
    File::open(options.archive.as_ref().context("Missing CLI archive")?)?
        .take(limit + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= limit, "CLI archive too large");
    let digest: String = Sha256::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    ensure!(
        digest.eq_ignore_ascii_case(options.sha256.as_deref().context("Missing SHA-256")?),
        "CLI archive SHA-256 mismatch"
    );
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    let mut remaining: u64 = 1024 * 1024 * 1024;
    for i in 0..zip.len() {
        let entry = zip.by_index(i)?;
        let path = entry.enclosed_name().context("Invalid CLI archive path")?;
        let root = path
            .iter()
            .next()
            .and_then(|s| s.to_str())
            .context("Invalid CLI entry")?;
        ensure!(
            !entry.is_symlink() && (CONTENT.contains(&root) || root == LOCK),
            "Unexpected CLI archive entry"
        );
        remaining = remaining
            .checked_sub(entry.size())
            .context("Expanded CLI archive too large")?;
    }
    zip.extract(stage)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for executable in [CLI, "server/tuki-server", "runtime/node"] {
            fs::set_permissions(stage.join(executable), fs::Permissions::from_mode(0o755))?;
        }
    }
    Ok(())
}

// The journal stores only an ID. Paths come from the installation directory,
// never from a file supplied by a release or a previous invocation.
struct Transaction {
    id: Uuid,
    root: PathBuf,
    stage: PathBuf,
    backup: PathBuf,
}

impl Transaction {
    // Only under the exclusive install lock, with no recovery journal.
    // An extraction can die before the release supplies its own lock file.
    fn prune(&self, stages: bool) {
        let Ok(entries) = fs::read_dir(&self.root) else {
            return;
        };
        let prefix = if stages { ".stage-" } else { "previous-" };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(id) = name.to_str().and_then(|s| s.strip_prefix(prefix)) else {
                continue;
            };
            let Ok(uuid) = Uuid::parse_str(id) else {
                continue;
            };
            let path = entry.path();
            if uuid == self.id || uuid.to_string() != id || !present(&path, true).unwrap_or(false) {
                continue;
            }
            let marker = path.join(if stages { EXTRACTING } else { LOCK });
            if !present(&marker, false).unwrap_or(false)
                || fs::read_to_string(&marker).ok().as_deref() != Some(id)
            {
                continue;
            }
            let Ok(files) = fs::read_dir(&path) else {
                continue;
            };
            if !files.into_iter().all(|file| {
                file.is_ok_and(|f| {
                    let name = f.file_name();
                    name == LOCK
                        || (stages && (name == EXTRACTING || name == JOURNAL))
                        || CONTENT.iter().any(|&part| name == part)
                })
            }) {
                continue;
            }
            // A user may still be serving from a complete stage or backup.
            let _lock = if stages && matches!(present(&path.join(LOCK), false), Ok(false)) {
                None
            } else {
                let Ok(lock) = update_lock(&path) else {
                    continue;
                };
                Some(lock)
            };
            let _ = fs::remove_dir_all(path);
        }
    }

    fn new(root: &Path, id: Uuid) -> Self {
        Self {
            id,
            root: root.to_owned(),
            stage: root.join(format!(".stage-{id}")),
            backup: root.join(format!("previous-{id}")),
        }
    }

    fn load(root: &Path) -> Result<Self> {
        let journal = root.join(JOURNAL);
        ensure!(present(&journal, false)?, "No interrupted CLI update");
        let id = Uuid::parse_str(&fs::read_to_string(journal)?)?;
        let tx = Self::new(root, id);
        for dir in [&tx.stage, &tx.backup] {
            ensure!(
                present(dir, true)?
                    && present(&dir.join(LOCK), false)?
                    && fs::read_to_string(dir.join(LOCK))? == id.to_string(),
                "Missing or mismatched recovery directory"
            );
            for entry in fs::read_dir(dir)? {
                let name = entry?.file_name();
                ensure!(
                    name == LOCK
                        || CONTENT.iter().any(|&part| name == part)
                        || (dir == &tx.stage
                            && name == EXTRACTING
                            && present(&dir.join(EXTRACTING), false)?
                            && fs::read_to_string(dir.join(EXTRACTING))? == id.to_string()),
                    "Unexpected recovery file"
                );
            }
        }
        Ok(tx)
    }

    fn begin(&self) -> Result<()> {
        fs::create_dir(&self.backup)?;
        let prepare = || -> Result<()> {
            let id = self.id.to_string();
            for path in [
                self.backup.join(LOCK),
                self.stage.join(LOCK),
                self.stage.join(JOURNAL),
            ] {
                let mut file = File::create(path)?;
                file.write_all(id.as_bytes())?;
                file.sync_all()?;
            }
            ensure!(
                self.rollback_moves()?.is_empty(),
                "Unexpected CLI backup contents"
            );
            // Publish the complete journal before moving any installed file.
            fs::rename(self.stage.join(JOURNAL), self.root.join(JOURNAL))?;
            Ok(())
        };
        if let Err(err) = prepare() {
            let _ = fs::remove_dir_all(&self.backup);
            return Err(err);
        }
        Ok(())
    }

    fn moves(&self) -> impl Iterator<Item = (PathBuf, PathBuf)> {
        // Move, never overwrite, the running image. Windows keeps it mapped
        // until the process exits. Replace it last so a CLI is always available.
        CONTENT.into_iter().flat_map(|name| {
            [
                (self.root.join(name), self.backup.join(name)),
                (self.stage.join(name), self.root.join(name)),
            ]
        })
    }

    fn rollback_moves(&self) -> Result<Vec<(PathBuf, PathBuf)>> {
        // A component is untouched, between its two renames, or fully swapped.
        // Undoing a rename returns it to the preceding state, so an interrupted
        // recovery can use exactly the same rules. Check every path first.
        let mut moves = Vec::new();
        for name in CONTENT.into_iter().rev() {
            let directory = matches!(name, "server" | "runtime" | "web");
            let old = self.backup.join(name);
            let new = self.stage.join(name);
            let live = self.root.join(name);
            match (
                present(&old, directory)?,
                present(&live, directory)?,
                present(&new, directory)?,
            ) {
                (false, true, true) if moves.is_empty() => continue,
                (true, true, false) => moves.push((live.clone(), new)),
                (true, false, true) if moves.is_empty() => {}
                _ => anyhow::bail!("Inconsistent recovery files for {name}"),
            }
            moves.push((old, live));
        }
        Ok(moves)
    }

    fn rollback(&self) -> Result<Value> {
        for (from, to) in self.rollback_moves()? {
            fs::rename(from, to)?;
        }
        let restored = version(&self.root)?;
        fs::remove_file(self.root.join(JOURNAL))?;
        fs::remove_file(self.backup.join(LOCK))?;
        fs::remove_dir(&self.backup)?;
        fs::remove_dir_all(&self.stage)?;
        Ok(json!({"restored": restored.to_string()}))
    }

    fn replace(
        &self,
        mut rename: impl FnMut(PathBuf, PathBuf) -> std::io::Result<()>,
    ) -> Result<()> {
        let mut swap = || -> Result<()> {
            for (from, to) in self.moves() {
                rename(from, to)?;
            }
            fs::remove_file(self.root.join(JOURNAL))?;
            Ok(())
        };
        if let Err(err) = swap() {
            Self::load(&self.root)?
                .rollback()
                .context("Could not roll back the CLI. Run tuki update --recover")?;
            return Err(err).context("Update failed. Restored previous CLI");
        }
        let _ = fs::remove_dir_all(&self.stage);
        Ok(())
    }
}

pub fn run(options: Options) -> Result<Value> {
    ensure!(
        std::env::current_exe()?
            .file_name()
            .is_some_and(|s| s == CLI),
        "Run update from the packaged CLI"
    );
    let dir = install_dir()?;
    ensure!(
        !(dir.ends_with("bin") && dir.join("../app-update.yml").is_file()),
        "Update the bundled CLI with Tuki desktop"
    );
    if options.recover {
        return recover(&dir);
    }
    install(&dir, &options)
}

fn update_lock(root: &Path) -> Result<File> {
    ensure!(
        present(&root.join(LOCK), false)?,
        "Run update from the packaged CLI"
    );
    let lock = File::open(root.join(LOCK))?;
    lock.try_lock()
        .context("Stop all hosts using this CLI before updating")?;
    Ok(lock)
}

fn recover(dir: &Path) -> Result<Value> {
    let root = if present(&dir.join(JOURNAL), false)? {
        dir
    } else {
        dir.parent()
            .filter(|parent| parent.join(JOURNAL).is_file())
            .context("No interrupted CLI update")?
    };
    let _lock = update_lock(root)?;
    let tx = Transaction::load(root)?;
    ensure!(
        dir == root || dir == tx.backup,
        "Use the original CLI or its matching backup"
    );
    // A new Windows executable cannot delete itself during rollback. The
    // previous executable can rename itself back into place while running.
    if cfg!(windows) && dir == root && present(&tx.backup.join(CLI), false)? {
        anyhow::bail!(
            "Run update --recover with the previous executable at {}",
            tx.backup.join(CLI).display()
        );
    }
    tx.rollback()
}

fn install(root: &Path, options: &Options) -> Result<Value> {
    let _lock = update_lock(root)?;
    check_idle(root)?;
    let old = version(root)?;
    let tx = Transaction::new(root, Uuid::new_v4());
    tx.prune(true);
    fs::create_dir(&tx.stage)?;
    let checked = (|| -> Result<Version> {
        fs::write(tx.stage.join(EXTRACTING), tx.id.to_string())?;
        unpack(options, &tx.stage)?;
        let next = version(&tx.stage)?;
        ensure!(
            next.cmp_precedence(&old).is_gt(),
            "Choose a newer CLI release"
        );
        tx.begin()?;
        Ok(next)
    })();
    let next = match checked {
        Ok(next) => next,
        Err(err) => {
            let _ = fs::remove_dir_all(&tx.stage);
            return Err(err);
        }
    };
    tx.replace(fs::rename)?;
    tx.prune(false);
    Ok(json!({"previous": old.to_string(), "version": next.to_string(), "backup": tx.backup}))
}

#[cfg(test)]
mod tests;
