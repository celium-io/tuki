//! One service per canonical profile. Only the executable search path is
//! retained from the installing shell. Host settings live in the profile.
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{env, fs, path::Path, process::Command};

#[derive(Clone, Copy, PartialEq, clap::Subcommand)]
pub enum Action {
    /// Start now and at user login using the saved configuration.
    Install,
    /// Check registration and process state. Use tuki status for API readiness.
    Status,
    /// Start the registered host.
    Start,
    /// Stop the host until the next login or explicit start.
    Stop,
    /// Restart the registered host.
    Restart,
    /// Stop and unregister the service without deleting data.
    Uninstall,
}

struct Service {
    label: String,
    owner: String,
    exe: String,
    profile: String,
    path: String,
}

fn fingerprint(value: &str) -> String {
    Sha256::digest(value.as_bytes())[..12]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

impl Service {
    fn new(exe: &str, profile: &str, path: &str) -> Result<Self> {
        for value in [exe, profile, path] {
            ensure!(!value.chars().any(char::is_control), "Invalid service path");
        }
        let label = format!("run.tuki.cli.{}", fingerprint(profile));
        Ok(Self {
            owner: format!("Tuki CLI {label} {}", fingerprint(exe)),
            label,
            exe: exe.into(),
            profile: profile.into(),
            path: path.into(),
        })
    }
}

fn check_stopped(profile: &Path) -> Result<()> {
    let path = profile.join("server.lock");
    if path.try_exists()? {
        fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)?
            .try_lock()
            .context("Stop the server using this profile before installing a service")?;
    }
    Ok(())
}

fn install(profile: &Path, mut manage: impl FnMut(Action) -> Result<Value>) -> Result<Value> {
    // Status validates the registration's owner before we trust or start it.
    let status = manage(Action::Status)?;
    if status["installed"] == true && status["running"] == true {
        return Ok(status);
    }
    check_stopped(profile)?;
    manage(if status["installed"] == true {
        Action::Start
    } else {
        Action::Install
    })
}

pub fn run(action: Action, profile: &Path) -> Result<Value> {
    if action == Action::Install {
        #[cfg(target_os = "linux")]
        ensure!(
            !env::var_os("APPDIR")
                .is_some_and(|root| { env::current_exe().is_ok_and(|exe| exe.starts_with(root)) }),
            "Install headless Tuki before registering a service. AppImage mounts are temporary."
        );
        fs::create_dir_all(profile)?;
    }
    let profile = if profile.try_exists()? {
        dunce::canonicalize(profile)?
    } else {
        profile.to_owned()
    };
    let exe = dunce::canonicalize(env::current_exe()?)?;
    let path = env::join_paths(
        env::split_paths(&env::var_os("PATH").unwrap_or_default()).filter(|p| p.is_absolute()),
    )?;
    let service = Service::new(
        exe.to_str().context("Invalid executable path")?,
        profile.to_str().context("Invalid data directory")?,
        path.to_str().context("Invalid PATH")?,
    )?;
    if action == Action::Install {
        return install(&profile, |op| manage(&service, op));
    }
    manage(&service, action)
}

fn manage(service: &Service, action: Action) -> Result<Value> {
    #[cfg(windows)]
    return windows::manage(service, action);
    #[cfg(not(windows))]
    {
        let (manager, directory) = if cfg!(target_os = "macos") {
            let uid = unix::invoke("/usr/bin/id", &["-u"])?.context("Missing user ID")?;
            (
                unix::Manager::Launchd(uid.trim().parse()?),
                dirs::home_dir()
                    .context("Missing home")?
                    .join("Library/LaunchAgents"),
            )
        } else {
            (
                unix::Manager::Systemd,
                dirs::config_dir()
                    .context("Missing config directory")?
                    .join("systemd/user"),
            )
        };
        manager.manage(service, action, &directory, unix::invoke)
    }
}

#[cfg(test)]
mod tests;
#[cfg(any(not(windows), test))]
mod unix;
#[cfg(any(windows, test))]
mod windows;
