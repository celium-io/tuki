use super::*;
use std::io::Write;
use zip::{ZipWriter, write::SimpleFileOptions};

struct TestDir(PathBuf);
impl Drop for TestDir {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn release(path: &Path, version: &str, extra: Option<&str>) -> Options {
    let mut zip = ZipWriter::new(Cursor::new(vec![]));
    let suffix = std::env::consts::EXE_SUFFIX;
    for name in [
        CLI,
        LOCK,
        MANIFEST,
        "runtime/LICENSE",
        "runtime/node_modules/npm/bin/npm-cli.js",
        "web/host.ts",
        "web/dist/index.html",
        "LICENSE",
        &format!("server/tuki-server{suffix}"),
        &format!("runtime/node{suffix}"),
    ]
    .into_iter()
    .chain(extra)
    {
        zip.start_file(name, SimpleFileOptions::default()).unwrap();
        if name == MANIFEST {
            let platform = if cfg!(windows) {
                "win32"
            } else if cfg!(target_os = "macos") {
                "darwin"
            } else {
                "linux"
            };
            let arch = if cfg!(target_arch = "x86_64") {
                "x64"
            } else {
                "arm64"
            };
            let value = json!({"version": version, "platform": platform, "arch": arch});
            serde_json::to_writer(&mut zip, &value).unwrap();
        } else if name != LOCK {
            zip.write_all(version.as_bytes()).unwrap();
        }
    }
    let bytes = zip.finish().unwrap().into_inner();
    let archive = path.join(format!("{version}.zip"));
    fs::write(&archive, &bytes).unwrap();
    Options {
        archive: Some(archive),
        sha256: Some(
            Sha256::digest(bytes)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect(),
        ),
        recover: false,
    }
}

fn temp() -> TestDir {
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    fs::create_dir(&dir).unwrap();
    unpack(&release(&dir, "1.0.0", None), &dir).unwrap();
    TestDir(dir)
}

#[test]
fn cleanup_skips_in_use_bundles_and_unrecognized_files() {
    let TestDir(ref dir) = temp();
    let active = Transaction::new(dir, Uuid::new_v4());
    let next = Transaction::new(dir, Uuid::new_v4());
    for (path, marker, stages) in [
        (&active.stage, EXTRACTING, true),
        (&active.backup, LOCK, false),
    ] {
        fs::create_dir(path).unwrap();
        unpack(&release(dir, "2.0.0", None), path).unwrap();
        fs::write(path.join(marker), active.id.to_string()).unwrap();
        let busy = host_lock(path).unwrap().unwrap();
        next.prune(stages);
        assert!(path.join(CLI).exists());
        drop(busy);
        fs::write(path.join("notes"), "keep").unwrap();
        next.prune(stages);
        assert!(path.join("notes").exists());
        fs::remove_file(path.join("notes")).unwrap();
        next.prune(stages);
        assert!(!path.exists());
    }
}

#[test]
fn updates_prune_owned_stages_and_keep_only_the_latest_backup() {
    let TestDir(ref dir) = temp();
    let old = install(dir, &release(dir, "1.1.0", None)).unwrap();
    let abandoned = Transaction::new(dir, Uuid::new_v4());
    fs::create_dir(&abandoned.stage).unwrap();
    fs::write(
        abandoned.stage.join(".extracting"),
        abandoned.id.to_string(),
    )
    .unwrap();
    fs::write(abandoned.stage.join(CLI), "partial").unwrap();
    let foreign = Transaction::new(dir, Uuid::new_v4());
    fs::create_dir(&foreign.stage).unwrap();
    fs::write(foreign.stage.join("notes"), "keep").unwrap();
    fs::create_dir(&foreign.backup).unwrap();
    fs::write(foreign.backup.join(LOCK), "other").unwrap();
    let latest = install(dir, &release(dir, "1.2.0", None)).unwrap();
    assert!(!abandoned.stage.exists());
    assert!(!Path::new(old["backup"].as_str().unwrap()).exists());
    assert_eq!(
        version(Path::new(latest["backup"].as_str().unwrap()))
            .unwrap()
            .to_string(),
        "1.1.0"
    );
    assert!(foreign.stage.join("notes").exists());
    assert!(foreign.backup.join(LOCK).exists());
}

#[test]
fn update_preserves_backup_and_unrelated_files() {
    let TestDir(ref dir) = temp();
    fs::write(dir.join("keep"), "user file").unwrap();
    let options = release(dir, "1.1.0", None);
    let out = install(dir, &options).unwrap();
    let backup = Path::new(out["backup"].as_str().unwrap());
    assert_eq!(version(backup).unwrap().to_string(), "1.0.0");
    for name in [CLI, "web/dist/index.html", "runtime/LICENSE"] {
        assert_eq!(fs::read_to_string(backup.join(name)).unwrap(), "1.0.0");
        assert_eq!(fs::read_to_string(dir.join(name)).unwrap(), "1.1.0");
    }
    assert_eq!(fs::read_to_string(dir.join("keep")).unwrap(), "user file");
    assert!(
        install(dir, &options)
            .unwrap_err()
            .to_string()
            .contains("newer")
    );
}

#[test]
fn running_host_and_invalid_bundles_leave_install_intact() {
    let TestDir(ref dir) = temp();
    let mut options = release(dir, "2.0.0", None);
    let lock = File::open(dir.join(LOCK)).unwrap();
    lock.try_lock_shared().unwrap();
    assert!(
        install(dir, &options)
            .unwrap_err()
            .to_string()
            .contains("Stop all")
    );
    #[cfg(unix)]
    lock.unlock().unwrap();
    drop(lock);
    options.sha256 = Some("a".repeat(64));
    assert!(
        install(dir, &options)
            .unwrap_err()
            .to_string()
            .contains("mismatch")
    );
    for path in ["../escape", "unrelated", "/file"] {
        let options = release(dir, "2.1.0", Some(path));
        assert!(install(dir, &options).is_err());
    }
    assert!(!dir.join("escape").exists());
    assert_eq!(version(dir).unwrap().to_string(), "1.0.0");
}

fn pending(dir: &Path) -> Transaction {
    let tx = Transaction::new(dir, Uuid::new_v4());
    fs::create_dir(&tx.stage).unwrap();
    fs::write(tx.stage.join(EXTRACTING), tx.id.to_string()).unwrap();
    unpack(&release(dir, "2.0.0", None), &tx.stage).unwrap();
    tx.begin().unwrap();
    tx
}

fn check_restored(tx: &Transaction) {
    assert_eq!(version(&tx.root).unwrap().to_string(), "1.0.0");
    for path in [
        "web/host.ts",
        "runtime/LICENSE",
        "LICENSE",
        &format!("server/tuki-server{}", std::env::consts::EXE_SUFFIX),
    ] {
        assert_eq!(fs::read_to_string(tx.root.join(path)).unwrap(), "1.0.0");
    }
    assert!(!tx.stage.exists());
    assert!(!tx.backup.exists());
    assert!(!tx.root.join(JOURNAL).exists());
    assert!(host_lock(&tx.root).unwrap().is_some());
}

#[test]
fn failed_swap_rolls_back_earlier_components() {
    let TestDir(ref dir) = temp();
    let tx = pending(dir);
    let err = tx
        .replace(|from, to| {
            if from == tx.stage.join(CLI) {
                return Err(ErrorKind::PermissionDenied.into());
            }
            fs::rename(from, to)
        })
        .unwrap_err();
    assert!(err.to_string().contains("Restored"));
    check_restored(&tx);
    assert_eq!(fs::read_to_string(dir.join(CLI)).unwrap(), "1.0.0");
}

#[test]
fn interrupted_swap_recovers_from_the_surviving_executable() {
    use clap::Parser;
    let current = std::env::current_exe().unwrap();
    if current.file_name().unwrap() == CLI {
        let dir = current.parent().unwrap();
        assert!(running_lock().is_err());
        if let Ok(step) = std::env::var("TUKI_TEST_UPDATE_STEP") {
            let step = step.parse::<usize>().unwrap();
            let _lock = update_lock(dir).unwrap();
            let tx = Transaction::load(dir).unwrap();
            let mut count = 0;
            tx.replace(|from, to| {
                fs::rename(from, to)?;
                count += 1;
                if count == step {
                    // Exit with the real exclusive lock held, without unwinding.
                    std::process::exit(73);
                }
                Ok(())
            })
            .unwrap();
            panic!("Expected to stop in a rename");
        }
        let cli = crate::Cli::try_parse_from([CLI, "update", "--recover"]).unwrap();
        let Some(crate::Command::Update(options)) = cli.command else {
            panic!()
        };
        if cfg!(windows)
            && dir.join(JOURNAL).is_file()
            && Transaction::load(dir).unwrap().backup.join(CLI).is_file()
        {
            assert!(
                run(options)
                    .unwrap_err()
                    .to_string()
                    .contains("previous executable")
            );
            std::process::exit(74);
        }
        assert_eq!(run(options).unwrap()["restored"], "1.0.0");
        return;
    }
    let TestDir(ref dir) = temp();
    fs::copy(current, dir.join(CLI)).unwrap();
    let child = |path: &Path| {
        let mut cmd = std::process::Command::new(path.join(CLI));
        cmd.args([
            "--exact",
            "update::tests::interrupted_swap_recovers_from_the_surviving_executable",
        ]);
        cmd
    };
    for step in 1..=CONTENT.len() * 2 {
        let tx = pending(dir);
        if step == CONTENT.len() * 2 {
            fs::copy(dir.join(CLI), tx.stage.join(CLI)).unwrap();
        }
        let out = child(dir)
            .env("TUKI_TEST_UPDATE_STEP", step.to_string())
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(73), "{out:?}");
        assert!(host_lock(dir).is_err());
        assert!(install(dir, &release(dir, "3.0.0", None)).is_err());
        let surviving = if dir.join(CLI).exists() {
            dir
        } else {
            &tx.backup
        };
        let mut out = child(surviving).output().unwrap();
        if cfg!(windows) && step == CONTENT.len() * 2 {
            assert_eq!(out.status.code(), Some(74), "{out:?}");
            assert!(host_lock(dir).is_err());
            out = child(&tx.backup).output().unwrap();
        }
        assert!(out.status.success(), "{out:?}");
        check_restored(&tx);
    }
}

#[test]
#[cfg(windows)]
fn blocked_rollback_preserves_recovery_files_until_retry() {
    use std::os::windows::fs::OpenOptionsExt;
    let TestDir(ref dir) = temp();
    let tx = pending(dir);
    // Deny renaming one of the old files after it has reached the backup.
    let mut held = None;
    let err = tx
        .replace(|from, to| {
            if from == tx.stage.join(CLI) {
                held = Some(
                    File::options()
                        .read(true)
                        .share_mode(0)
                        .open(tx.backup.join("LICENSE"))?,
                );
                return Err(ErrorKind::PermissionDenied.into());
            }
            fs::rename(from, to)
        })
        .unwrap_err();
    assert!(err.to_string().contains("--recover"));
    assert!(host_lock(dir).is_err());
    assert!(dir.join(CLI).is_file());
    assert!(tx.stage.join(CLI).is_file());
    assert!(tx.backup.join("LICENSE").is_file());
    drop(held);
    recover(dir).unwrap();
    check_restored(&tx);
}

#[test]
fn recovery_checks_every_path_before_moving_and_can_resume() {
    let TestDir(ref dir) = temp();
    let tx = pending(dir);
    for (from, to) in tx.moves() {
        fs::rename(from, to).unwrap();
    }
    fs::create_dir(tx.stage.join("server")).unwrap();
    assert!(recover(&tx.backup).is_err());
    assert!(tx.backup.join(CLI).exists());
    assert!(tx.root.join(JOURNAL).exists());
    fs::remove_dir(tx.stage.join("server")).unwrap();
    assert!(recover(&tx.stage).is_err());
    let journal = dir.join(JOURNAL);
    fs::write(&journal, "../another-folder").unwrap();
    assert!(recover(&tx.backup).is_err());
    fs::write(&journal, tx.id.to_string()).unwrap();
    fs::write(tx.stage.join(LOCK), Uuid::new_v4().to_string()).unwrap();
    assert!(recover(&tx.backup).is_err());
    fs::write(tx.stage.join(LOCK), tx.id.to_string()).unwrap();
    // Interrupt rollback while the new executable is back in staging.
    let (from, to) = tx.rollback_moves().unwrap().remove(0);
    fs::rename(from, to).unwrap();
    assert!(!dir.join(CLI).exists());
    recover(&tx.backup).unwrap();
    check_restored(&tx);
}

#[test]
fn running_cli_can_replace_its_executable() {
    let current = std::env::current_exe().unwrap();
    if current.file_name().unwrap() == CLI {
        let dir = current.parent().unwrap();
        assert!(dir.join("update-test-marker").is_file());
        let options = release(dir, "2.0.0", None);
        let lock = running_lock().unwrap().unwrap();
        assert!(run(options).is_err());
        #[cfg(unix)]
        lock.unlock().unwrap();
        drop(lock);
        run(release(dir, "2.0.0", None)).unwrap();
        return;
    }
    let TestDir(ref dir) = temp();
    File::create_new(dir.join("update-test-marker")).unwrap();
    fs::copy(current, dir.join(CLI)).unwrap();
    let out = std::process::Command::new(dir.join(CLI))
        .args([
            "--exact",
            "update::tests::running_cli_can_replace_its_executable",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{} {}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(fs::read_to_string(dir.join(CLI)).unwrap(), "2.0.0");
}
