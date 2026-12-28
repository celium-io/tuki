//! Versioned, logical workspace snapshots. Only the host process can select paths.
//! No SQLite file, SQL, executable or archive path is accepted from the backup.
use crate::runtime::preferences;
use crate::snapshot::{AppEntry, Backup, Conversation, Family};
use crate::storage::{
    Operation, Result, Storage,
    sqlite::backup::{apps, open_snapshot, restore_database},
};
use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, ErrorKind, Read, Seek, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

const LEGACY_LIMIT: u64 = 256 * 1024 * 1024;
// Bound one untrusted record, never the combined length of the history.
const RECORD_LIMIT: u64 = 512 * 1024 * 1024;
const STREAM_MAGIC: &str = "TUKI-BACKUP 3 ";
const APP_MAGIC: &str = "TUKI-BACKUP 4 ";
// One definition (256 KiB) plus its envelope, or one smaller record.
const APP_ENTRY_LIMIT: u64 = 300 * 1024;
pub(crate) const MAGIC: &str = "TUKI-BACKUP 2 ";
#[cfg(test)]
pub(crate) const LEGACY_MAGIC: &str = "TUKI-BACKUP 1 ";

#[cfg(test)]
pub(crate) fn snapshot(dir: &Path) -> Result<Backup> {
    Backup::capture(&mut open_snapshot(dir)?)
}

pub(crate) fn digest(data: &[u8]) -> String {
    BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(data))
}

#[derive(Debug)]
struct Public(&'static str);
impl std::fmt::Display for Public {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for Public {}
const TOO_LARGE: Public = Public(
    "One thread or the workspace settings exceed 512 MiB. Keep the original profile and contact support.",
);
const DAMAGED: Public = Public("This backup is damaged or incomplete. Choose another copy.");
const CHANGED: Public = Public("The file changed. Select it again before continuing.");

#[derive(Default)]
struct Counts {
    threads: usize,
    queued: usize,
    entries: usize,
}

impl Counts {
    fn add(&mut self, c: &Conversation) {
        self.threads += 1;
        self.queued += c.outbox["queue"].as_array().map_or(0, Vec::len);
        self.entries += c.entries.len();
    }

    fn report(&self, backup: &Backup, hash: &str) -> Value {
        json!({
            "digest":hash, "created":backup.created, "projects":backup.projects,
            "threads":self.threads, "schedules":backup.schedules.len(),
            "queued":self.queued, "entries":self.entries,
        })
    }
}

// V3 hashes the count, one line per conversation and the final workspace metadata.
// JSON escapes embedded newlines. Keep small archives readable by v2 clients.
fn write_backup(dir: &Path, file: &mut File) -> Result<String> {
    let mut db = open_snapshot(dir)?;
    let apps = apps::Source::inspect(&db)?;
    let mut backup = Backup::metadata(&mut db)?;
    let threads: Vec<Value> = serde_json::from_value(db.execute(Operation::Threads)?)?;
    let mut family = Family::default();
    let descriptor = dir.join("running.json");
    let live: Value = if descriptor.try_exists()? {
        serde_json::from_slice(&fs::read(descriptor)?)?
    } else {
        Value::Null
    };
    // A live private link may have been pasted into any draft or message.
    let check = |bytes: &[u8]| -> Result<()> {
        let text = std::str::from_utf8(bytes)?;
        for key in ["token", "clientToken", "web"] {
            if live[key]
                .as_str()
                .is_some_and(|token| !token.is_empty() && text.contains(token))
            {
                return Err(Public("Remove private connection links from conversations, drafts and app data before saving a backup.").into());
            }
        }
        Ok(())
    };
    let count = threads.len();
    let mut sha = Sha256::new();
    let mut streaming = apps.is_some();
    let mut size = backup.encode()?.len() as u64;
    // Reserve the fixed-width header. It is filled only after every record passes validation.
    file.write_all(format!("{STREAM_MAGIC}{}\n", digest(&[])).as_bytes())?;
    let mut line = |bytes: &[u8]| -> Result<()> {
        if bytes.len() as u64 > RECORD_LIMIT {
            return Err(TOO_LARGE.into());
        }
        check(bytes)?;
        sha.update(bytes);
        sha.update(b"\n");
        file.write_all(bytes)?;
        file.write_all(b"\n")?;
        Ok(())
    };
    if streaming {
        line(count.to_string().as_bytes())?;
    }
    for thread in threads {
        let mut c = Conversation::capture(&mut db, thread)?;
        c.validate(&mut family).map_err(|_| Public("Tuki cannot include a conversation in this backup. Keep the original profile and check for updates."))?;
        let bytes = c.encode()?;
        size += bytes.len() as u64;
        if !streaming && size > 8 * 1024 * 1024 {
            streaming = true;
            line(count.to_string().as_bytes())?;
            for queued in std::mem::take(&mut backup.conversations) {
                line(&queued.encode()?)?;
            }
        }
        if streaming {
            line(&bytes)?;
        } else {
            backup.conversations.push(c);
        }
    }
    backup.finish(&family)?;
    let payload = backup.encode()?;
    let (magic, hash) = if streaming {
        // V4 adds a counted section before workspace metadata. Keep V2/V3
        // exports readable by older clients for profiles without apps.
        let magic = if let Some(apps) = apps {
            line(apps.count.to_string().as_bytes())?;
            apps.stream(&db, |entry| line(&entry.encode()?))?;
            APP_MAGIC
        } else {
            STREAM_MAGIC
        };
        line(&payload)?;
        (magic, BASE64_URL_SAFE_NO_PAD.encode(sha.finalize()))
    } else {
        check(&payload)?;
        file.write_all(&payload)?;
        (MAGIC, digest(&payload))
    };
    file.rewind()?;
    file.write_all(format!("{magic}{hash}\n").as_bytes())?;
    file.sync_all()?;
    Ok(hash)
}

pub(crate) fn export(dir: &Path, path: &Path) -> Result<Value> {
    publish(dir, path, None)
}

// The picker returns a path, not the file the user agreed to replace. Bind
// confirmation to that file and check it again after the slow backup write.
pub(crate) fn identity(path: &Path) -> Result<String> {
    let info = path.symlink_metadata()?;
    if !info.is_file()
        || !path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("tuki"))
    {
        return Err(Public("Choose a regular .tuki file to replace.").into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        Ok(format!(
            "{}:{}:{}:{}:{}:{}:{}",
            info.dev(),
            info.ino(),
            info.len(),
            info.mtime(),
            info.mtime_nsec(),
            info.ctime(),
            info.ctime_nsec()
        ))
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt as _;
        // Stable Rust has no Windows change time. Stream the contents while
        // denying writes and deletion, without following reparse points.
        let mut file = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .custom_flags(0x0020_0000)
            .open(path)?;
        let stamp = winapi_util::file::information(&file)?;
        if stamp.file_attributes() & 0x400 != 0 || !file.metadata()?.is_file() {
            return Err(CHANGED.into());
        }
        let mut sha = Sha256::new();
        let mut buf = [0; 64 * 1024];
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            sha.update(&buf[..n]);
        }
        Ok(format!(
            "{}:{}:{}:{}:{}",
            stamp.volume_serial_number(),
            stamp.file_index(),
            stamp.file_size(),
            stamp.last_write_time().ok_or(CHANGED)?,
            BASE64_URL_SAFE_NO_PAD.encode(sha.finalize())
        ))
    }
}

pub(crate) fn publish(dir: &Path, path: &Path, original: Option<&str>) -> Result<Value> {
    let temp = path.with_file_name(format!(".{}.partial", Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options.open(&temp)?;
    let save = || -> Result<Value> {
        let hash = write_backup(dir, &mut file)?;
        drop(file);
        let (_, report) = read(&temp, &mut |_| Ok(()))?;
        if report["digest"] != hash {
            return Err(Public(
                "Backup verification failed. Keep the original file and try another drive.",
            )
            .into());
        }
        if let Some(stamp) = original {
            if stamp != identity(path)? {
                return Err(CHANGED.into());
            }
            fs::rename(&temp, path)?;
        } else {
            // Concurrent exports and daily copies must never replace a file.
            fs::hard_link(&temp, path)?;
        }
        Ok(report)
    };
    let result = save();
    let _ = fs::remove_file(temp);
    result
}

fn read_line(reader: &mut impl BufRead, limit: u64) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(limit + 1).read_until(b'\n', &mut bytes)?;
    if bytes.len() as u64 > limit && bytes.last() != Some(&b'\n') {
        return Err(TOO_LARGE.into());
    }
    if bytes.pop() != Some(b'\n') {
        return Err(DAMAGED.into());
    }
    Ok(bytes)
}

pub(crate) fn read(
    path: &Path,
    write: &mut dyn FnMut(Conversation) -> Result<()>,
) -> Result<(Backup, Value)> {
    read_into(path, write, None)
}

pub(crate) fn read_into(
    path: &Path,
    write: &mut dyn FnMut(Conversation) -> Result<()>,
    target: Option<apps::Target<'_>>,
) -> Result<(Backup, Value)> {
    let file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(Public("Choose a regular Tuki backup file.").into());
    }
    let mut reader = BufReader::new(file);
    let mut header = Vec::new();
    reader.by_ref().take(100).read_until(b'\n', &mut header)?;
    let fields = header
        .strip_prefix(b"TUKI-BACKUP ")
        .ok_or(Public("This is not a Tuki backup. Choose a .tuki file."))?;
    let (version, expected) = std::str::from_utf8(fields)
        .ok()
        .and_then(|text| text.strip_suffix('\n'))
        .and_then(|text| text.split_once(' '))
        .ok_or(DAMAGED)?;
    let mut counts = Counts::default();
    let mut backup: Backup;
    if version == "3" || version == "4" {
        let mut sha = Sha256::new();
        let mut next = |limit| -> Result<Vec<u8>> {
            let bytes = read_line(&mut reader, limit)?;
            sha.update(&bytes);
            sha.update(b"\n");
            Ok(bytes)
        };
        let count = std::str::from_utf8(&next(20)?)?.parse::<usize>()?;
        let mut family = Family::default();
        for _ in 0..count {
            let bytes = next(RECORD_LIMIT)?;
            let mut c: Conversation = serde_json::from_slice(&bytes)?;
            c.validate(&mut family)?;
            if c.encode()? != bytes {
                return Err(DAMAGED.into());
            }
            counts.add(&c);
            write(c)?;
        }
        if version == "4" {
            let apps = std::str::from_utf8(&next(20)?)?.parse::<i64>()?;
            apps::load(target, apps, || {
                let bytes = next(APP_ENTRY_LIMIT)?;
                let entry: AppEntry = serde_json::from_slice(&bytes)?;
                if entry.encode()? != bytes {
                    return Err(DAMAGED.into());
                }
                Ok(entry)
            })?;
        }
        let bytes = next(RECORD_LIMIT)?;
        if !reader.fill_buf()?.is_empty()
            || BASE64_URL_SAFE_NO_PAD.encode(sha.finalize()) != expected
        {
            return Err(DAMAGED.into());
        }
        backup = serde_json::from_slice(&bytes)?;
        backup.finish(&family)?;
        if !backup.conversations.is_empty() || backup.encode()? != bytes {
            return Err(DAMAGED.into());
        }
    } else if version == "1" || version == "2" {
        let mut bytes = Vec::new();
        reader.take(LEGACY_LIMIT + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > LEGACY_LIMIT || digest(&bytes) != expected {
            return Err(DAMAGED.into());
        }
        backup = serde_json::from_slice(&bytes)?;
        if version == "1"
            && backup.conversations.iter().any(|c| {
                !c.profile.is_empty()
                    || c.outbox["queue"].as_array().is_some_and(|queue| {
                        queue.iter().any(|item| item.get("queuedAt").is_some())
                    })
            })
        {
            return Err(DAMAGED.into());
        }
        backup.validate()?;
        // An attacker can rebuild a checksum. Never accept fields dropped by projection.
        if backup.encode()? != bytes {
            return Err(DAMAGED.into());
        }
        for c in std::mem::take(&mut backup.conversations) {
            counts.add(&c);
            write(c)?;
        }
    } else if version.parse::<u32>().is_ok_and(|v| v > 4) {
        return Err(Public(
            "This backup needs a newer version of Tuki. Update Tuki and try again.",
        )
        .into());
    } else {
        return Err(DAMAGED.into());
    }
    let report = counts.report(&backup, expected);
    Ok((backup, report))
}

pub(crate) fn restore(path: &Path, reviewed: &str, parent: &Path) -> Result<Value> {
    let name = format!("Tuki-{}", Uuid::new_v4());
    let stage = parent.join(format!(".{name}.partial"));
    let profile = parent.join(name);
    let builder = &mut fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    builder.create(&stage)?;
    let publish = || -> Result<()> {
        restore_database(&stage, |write, target| {
            let (mut backup, report) = read_into(
                path,
                &mut |mut c| {
                    c.wake_if_due();
                    write(c)
                },
                Some(target),
            )?;
            if reviewed != report["digest"] {
                return Err(CHANGED.into());
            }
            preferences::migrate_theme(&mut backup.preferences);
            Ok(backup)
        })?;
        fs::rename(&stage, &profile)?;
        Ok(())
    };
    if let Err(error) = publish() {
        let _ = fs::remove_dir_all(&stage);
        return Err(error);
    }
    Ok(json!({"profile": profile}))
}

pub fn run(args: &[String]) -> Result<()> {
    let profile = || {
        std::env::var_os("TUKI_DATA_DIR")
            .map(PathBuf::from)
            .ok_or("Missing profile")
    };
    let result = match args {
        [op, file] if op == "export" => export(&profile()?, Path::new(file)),
        [op, file] if op == "identify" => identity(Path::new(file)).map(Value::String),
        [op, file, stamp] if op == "replace" => publish(&profile()?, Path::new(file), Some(stamp)),
        [op, file] if op == "review" => {
            read(Path::new(file), &mut |_| Ok(())).map(|(_, report)| report)
        }
        [op, file, digest, parent] if op == "restore" => {
            restore(Path::new(file), digest, Path::new(parent))
        }
        _ => return Err("Invalid backup command".into()),
    };
    // Parsing errors may contain untrusted values. Never send them to logs or viewers.
    let value = result.inspect_err(|error| {
        let message = if let Some(reason) = error.downcast_ref::<Public>() {
            reason.0
        } else if let Some(io) = error.downcast_ref::<std::io::Error>() {
            match io.kind() {
                ErrorKind::StorageFull => "The drive is full. Free some space or choose another drive.",
                ErrorKind::PermissionDenied => "Tuki cannot access this location. Check its permissions.",
                ErrorKind::AlreadyExists => "A file already exists here. Choose a new name.",
                ErrorKind::NotFound => "The file or folder is missing. Choose another location.",
                ErrorKind::Unsupported => "This drive cannot save a backup. Choose a local drive that supports hard links.",
                _ => "The drive could not complete the backup operation. Try another location.",
            }
        } else if matches!(args[0].as_str(), "export" | "replace") {
            "Tuki could not include all workspace data. Keep your original profile and check for updates."
        } else {
            DAMAGED.0
        };
        println!("{}", json!({"error": message}));
    }).map_err(|_| "Backup operation failed.")?;
    println!("{value}");
    Ok(())
}
