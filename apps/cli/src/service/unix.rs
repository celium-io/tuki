use super::*;
use serde_json::json;
use std::io::Write;

pub(super) enum Manager {
    Systemd,
    Launchd(u32),
}

#[cfg(not(windows))]
pub(super) fn invoke(program: &str, args: &[&str]) -> Result<Option<String>> {
    let output = Command::new(program)
        .args(args)
        .output()
        .with_context(|| format!("Cannot start {program}"))?;
    // launchctl print reports ESRCH / service-not-found after bootout.
    if args.first() == Some(&"print") && matches!(output.status.code(), Some(3 | 113)) {
        return Ok(None);
    }
    ensure!(
        output.status.success(),
        "{program} failed: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(Some(String::from_utf8(output.stdout)?))
}

impl Manager {
    fn definition(&self, service: &Service) -> String {
        let Service {
            label,
            owner,
            exe,
            profile,
            path,
        } = service;
        match self {
            Self::Systemd => {
                let quote = |text: &str| {
                    text.replace('\\', "\\\\")
                        .replace('"', "\\\"")
                        .replace('%', "%%")
                };
                format!(
                    "# {owner}\n[Unit]\nDescription=Tuki host\n[Service]\nType=exec\n\
                     ExecStart=:\"{}\" --data-dir \"{}\" serve\nEnvironment=\"PATH={}\"\n\
                     Restart=on-failure\nRestartSec=5\n[Install]\nWantedBy=default.target\n",
                    quote(exe),
                    quote(profile),
                    quote(path)
                )
            }
            Self::Launchd(_) => {
                let xml = |text: &str| {
                    text.replace('&', "&amp;")
                        .replace('<', "&lt;")
                        .replace('>', "&gt;")
                };
                format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>
<!-- {owner} -->
<plist version="1.0"><dict>
<key>Label</key><string>{label}</string>
<key>ProgramArguments</key><array>
<string>{}</string><string>--data-dir</string><string>{}</string><string>serve</string>
</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>{}</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict></plist>
"#,
                    xml(exe),
                    xml(profile),
                    xml(path)
                )
            }
        }
    }

    pub(super) fn manage(
        &self,
        service: &Service,
        action: Action,
        dir: &Path,
        mut call: impl FnMut(&str, &[&str]) -> Result<Option<String>>,
    ) -> Result<Value> {
        use Action::*;
        let label = &service.label;
        let name = match self {
            Self::Systemd => format!("{label}.service"),
            Self::Launchd(_) => format!("{label}.plist"),
        };
        let file = dir.join(&name);
        let installed = file.try_exists()?;
        let install_failed = |error| {
            if action == Install {
                let _ = fs::remove_file(&file);
            }
            error
        };
        if action == Install {
            ensure!(!installed, "A service already exists for this profile");
            fs::create_dir_all(dir)?;
            let mut unit = fs::File::create_new(&file)?;
            if let Err(err) = unit.write_all(self.definition(service).as_bytes()) {
                let _ = fs::remove_file(&file);
                return Err(err.into());
            }
        } else if installed {
            let marker = match self {
                Self::Systemd => format!("# {}", service.owner),
                Self::Launchd(_) => format!("<!-- {} -->", service.owner),
            };
            ensure!(
                fs::symlink_metadata(&file)?.is_file()
                    && fs::read_to_string(&file)?
                        .lines()
                        .any(|line| line == marker),
                "The service belongs to another installation"
            );
        } else {
            ensure!(
                matches!(action, Status | Uninstall),
                "Run tuki service install first"
            );
            return Ok(json!({"service":label, "installed":false, "running":false}));
        }
        let running = match self {
            Self::Systemd => {
                let mut systemctl =
                    |args: &[&str]| call("/usr/bin/systemctl", &[&["--user"], args].concat());
                match action {
                    Install => {
                        systemctl(&["daemon-reload"]).map_err(install_failed)?;
                        if let Err(err) = systemctl(&["enable", "--now", &name]) {
                            // enable --now can create the link before starting the process.
                            systemctl(&["disable", "--now", &name]).context(
                                "Service install incomplete. Run tuki service uninstall",
                            )?;
                            return Err(install_failed(err));
                        }
                    }
                    Uninstall => {
                        systemctl(&["disable", "--now", &name])?;
                        fs::remove_file(file)?;
                        systemctl(&["daemon-reload"])?;
                    }
                    Start => {
                        systemctl(&["start", &name])?;
                    }
                    Stop => {
                        systemctl(&["stop", &name])?;
                    }
                    Restart => {
                        systemctl(&["restart", &name])?;
                    }
                    Status => {}
                }
                action != Uninstall
                    && systemctl(&["show", "--property=ActiveState", "--value", &name])?
                        .is_some_and(|state| state.trim() == "active")
            }
            Self::Launchd(uid) => {
                let domain = format!("gui/{uid}");
                let job = format!("{domain}/{label}");
                let mut launchctl = |args: &[&str]| call("/bin/launchctl", args);
                let loaded = launchctl(&["print", &job])
                    .map_err(install_failed)?
                    .is_some();
                match action {
                    Uninstall | Stop => {
                        if loaded {
                            launchctl(&["bootout", &job])?;
                        }
                        if action == Uninstall {
                            fs::remove_file(file)?;
                        }
                    }
                    Start | Install | Restart if !loaded => {
                        let path = file
                            .to_str()
                            .context("Invalid service path")
                            .map_err(install_failed)?;
                        launchctl(&["bootstrap", &domain, path]).map_err(install_failed)?;
                    }
                    Restart => {
                        launchctl(&["kickstart", "-k", &job])?;
                    }
                    Start => {
                        launchctl(&["kickstart", &job])?;
                    }
                    Install => {
                        return Err(install_failed(anyhow::anyhow!(
                            "Another Tuki service is already loaded"
                        )));
                    }
                    Status => {}
                }
                !matches!(action, Stop | Uninstall)
                    && launchctl(&["print", &job])?
                        .is_some_and(|state| state.lines().any(|s| s.trim() == "state = running"))
            }
        };
        Ok(json!({"service":label, "installed":action!=Uninstall, "running":running}))
    }
}
