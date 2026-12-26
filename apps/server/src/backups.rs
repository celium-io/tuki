//! Versioned, logical workspace snapshots. Only the host process can select paths.
//! No SQLite file, SQL, executable or archive path is accepted from the backup.
use crate::runtime::preferences;
use crate::snapshot::Backup;
use crate::storage::{
    Result,
    sqlite::backup::{open_snapshot, restore_database},
};
use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::PathBuf,
};
use uuid::Uuid;

const MAX_BYTES: u64 = 256 * 1024 * 1024;
pub(crate) const MAGIC: &str = "TUKI-BACKUP 2 ";
pub(crate) const LEGACY_MAGIC: &str = "TUKI-BACKUP 1 ";

pub(crate) fn snapshot(dir: &Path) -> Result<Backup> {
    Backup::capture(&mut open_snapshot(dir)?)
}

pub(crate) fn digest(data: &[u8]) -> String {
    BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(data))
}

fn report(backup: &Backup, hash: &str) -> Value {
    json!({
        "digest":hash, "created":backup.created, "projects":backup.projects,
        "threads":backup.conversations.len(), "schedules":backup.schedules.len(),
        "queued":backup.conversations.iter().filter_map(|c| c.outbox["queue"].as_array()).map(Vec::len).sum::<usize>(),
        "entries":backup.conversations.iter().map(|c| c.entries.len()).sum::<usize>(),
    })
}

pub(crate) fn export(dir: &Path, path: &Path) -> Result<Value> {
    let backup = snapshot(dir)?;
    let data = backup.encode()?;
    // A user may have pasted the current private link into a draft. Fail closed
    // instead of exporting or silently editing it. No descriptor fields are copied.
    let descriptor = dir.join("running.json");
    if descriptor.try_exists()? {
        let live: Value = serde_json::from_slice(&fs::read(descriptor)?)?;
        let text = std::str::from_utf8(&data)?;
        for key in ["token", "clientToken", "web"] {
            if live[key]
                .as_str()
                .is_some_and(|token| !token.is_empty() && text.contains(token))
            {
                return Err("Remove private connection credentials from the workspace".into());
            }
        }
    }
    let hash = digest(&data);
    let summary = report(&backup, &hash);
    drop(backup);
    let header = format!("{MAGIC}{hash}\n");
    if (header.len() + data.len()) as u64 > MAX_BYTES {
        return Err("Backup exceeds 256 MiB".into());
    }
    let temp = path.with_file_name(format!(".{}.partial", Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options.open(&temp)?;
    let publish = || -> Result<()> {
        file.write_all(header.as_bytes())?;
        file.write_all(&data)?;
        file.sync_all()?;
        drop(file);
        drop(data);
        // Exercise the actual reader before reporting success, including on daily copies.
        if read(&temp)?.1 != hash {
            return Err("Backup verification failed".into());
        }
        // Atomic publication without replacing an existing file, even on a race.
        fs::hard_link(&temp, path)?;
        Ok(())
    };
    let result = publish();
    let _ = fs::remove_file(temp);
    result?;
    Ok(summary)
}

pub(crate) fn read(path: &Path) -> Result<(Backup, String)> {
    let file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err("Choose a backup file".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("Backup exceeds 256 MiB".into());
    }
    let split = bytes
        .iter()
        .position(|&b| b == b'\n')
        .ok_or("Incomplete backup")?;
    let payload = &bytes[split + 1..];
    let hash = digest(payload);
    let legacy = bytes[..split] == *format!("{LEGACY_MAGIC}{hash}").as_bytes();
    if !legacy && bytes[..split] != *format!("{MAGIC}{hash}").as_bytes() {
        return Err("Unsupported version or damaged backup".into());
    }
    let mut backup: Backup = serde_json::from_slice(payload)?;
    if legacy
        && backup.conversations.iter().any(|c| {
            !c.profile.is_empty()
                || c.outbox["queue"]
                    .as_array()
                    .is_some_and(|queue| queue.iter().any(|item| item.get("queuedAt").is_some()))
        })
    {
        return Err("Activity timing requires a version 2 backup".into());
    }
    backup.validate()?;
    // Reject fields dropped by projection, including injected live state, even if
    // someone rebuilt the checksum. The digest alone is not an authenticity check.
    if backup.encode()? != payload {
        return Err("Non-portable data in backup".into());
    }
    Ok((backup, hash))
}

pub(crate) fn restore(path: &Path, reviewed: &str, parent: &Path) -> Result<Value> {
    let (mut backup, hash) = read(path)?;
    if reviewed != hash {
        return Err("The file changed after review".into());
    }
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
        // Upgrade only the restored copy after verifying the reviewed bytes.
        preferences::migrate_theme(&mut backup.preferences);
        restore_database(&stage, backup)?;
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
    let result = match args {
        [op, file] if op == "export" => {
            let dir = PathBuf::from(std::env::var_os("TUKI_DATA_DIR").ok_or("Missing profile")?);
            export(&dir, Path::new(file))
        }
        [op, file] if op == "review" => read(Path::new(file)).map(|(b, hash)| report(&b, &hash)),
        [op, file, digest, parent] if op == "restore" => {
            restore(Path::new(file), digest, Path::new(parent))
        }
        _ => return Err("Invalid backup command".into()),
    };
    // Parsing errors may contain untrusted values. Never send them to logs or viewers.
    let value =
        result.map_err(|_| "Backup operation failed. Check the file, location and format.")?;
    println!("{value}");
    Ok(())
}
