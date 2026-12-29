use super::*;
use unix::Manager;
use uuid::Uuid;

fn fixture() -> Service {
    Service::new("/srv/demo & docs/tuki", "/tmp/cli 10% $host", "/bin:/tools").unwrap()
}

#[test]
fn systemd_uses_user_units_and_keeps_other_profiles_and_other_installs_separate() {
    let dir = env::temp_dir().join(Uuid::new_v4().to_string());
    let service = fixture();
    let other = Service::new("/srv/tools/tuki", &service.profile, "/bin").unwrap();
    let neighbor = Service::new("/srv/tools/tuki", "/tmp/second", "/bin").unwrap();
    let mut calls = vec![];
    let mut manage = |who: &Service, action| {
        Manager::Systemd.manage(who, action, &dir, |program, args| {
            assert_eq!(program, "/usr/bin/systemctl");
            assert_eq!(args[0], "--user");
            calls.push(args.join(" "));
            Ok(Some("active\n".into()))
        })
    };
    let file = dir.join(format!("{}.service", service.label));
    assert_eq!(
        manage(&service, Action::Status).unwrap()["installed"],
        false
    );
    assert_eq!(manage(&service, Action::Install).unwrap()["running"], true);
    let unit = fs::read_to_string(&file).unwrap();
    assert!(
        unit.contains(
            r#"ExecStart=:"/srv/demo & docs/tuki" --data-dir "/tmp/cli 10%% $host" serve"#
        )
    );
    assert!(unit.contains(r#"Environment="PATH=/bin:/tools""#));
    assert!(manage(&other, Action::Install).is_err());
    assert!(manage(&other, Action::Uninstall).is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), unit);
    assert_eq!(
        manage(&neighbor, Action::Status).unwrap()["installed"],
        false
    );
    manage(&service, Action::Restart).unwrap();
    assert_eq!(
        manage(&service, Action::Uninstall).unwrap()["installed"],
        false
    );
    assert!(!file.exists());
    assert_eq!(
        calls,
        [
            "--user daemon-reload".to_owned(),
            format!("--user enable --now {}.service", service.label),
            format!(
                "--user show --property=ActiveState --value {}.service",
                service.label
            ),
            format!("--user restart {}.service", service.label),
            format!(
                "--user show --property=ActiveState --value {}.service",
                service.label
            ),
            format!("--user disable --now {}.service", service.label),
            "--user daemon-reload".to_owned(),
        ]
    );
    fs::remove_dir(dir).unwrap();
}

#[test]
fn a_running_server_prevents_service_installation() {
    let dir = env::temp_dir().join(Uuid::new_v4().to_string());
    fs::create_dir(&dir).unwrap();
    let lock = fs::File::create_new(dir.join("server.lock")).unwrap();
    lock.try_lock().unwrap();
    let active = serde_json::json!({"installed":true, "running":true});
    let result = install(&dir, |action| {
        assert!(action == Action::Status);
        Ok(active.clone())
    })
    .unwrap();
    assert_eq!(result, active);
    assert!(install(&dir, |_| Ok(serde_json::json!({"installed":false}))).is_err());
    assert!(
        check_stopped(&dir)
            .unwrap_err()
            .to_string()
            .contains("Stop the server")
    );
    // A second descriptor can keep a Unix file lock alive after the first closes.
    #[cfg(unix)]
    let _retained = lock.try_clone().unwrap();
    #[cfg(unix)]
    lock.unlock().unwrap();
    drop(lock);
    let mut called = Vec::new();
    install(&dir, |action| {
        called.push(action);
        Ok(serde_json::json!({"installed":true, "running":false}))
    })
    .unwrap();
    assert!(called == [Action::Status, Action::Start]);
    check_stopped(&dir).unwrap();
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn failed_registration_does_not_occupy_the_profile() {
    let dir = env::temp_dir().join(Uuid::new_v4().to_string());
    for manager in [Manager::Launchd(501), Manager::Systemd] {
        let error = manager
            .manage(&fixture(), Action::Install, &dir, |_, args| match args {
                ["print", _] => Ok(None),
                ["--user", "daemon-reload"] | ["--user", "disable", "--now", _] => Ok(None),
                ["bootstrap", ..] | ["--user", "enable", ..] => {
                    anyhow::bail!("registration refused")
                }
                _ => panic!("unexpected registration operation {args:?}"),
            })
            .unwrap_err();
        assert!(error.to_string().contains("registration refused"));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
    }
    fs::remove_dir(dir).unwrap();
}

#[test]
fn launch_agent_starts_and_stops_only_the_named_gui_job() {
    let dir = env::temp_dir().join(Uuid::new_v4().to_string());
    let service = fixture();
    let file = dir.join(format!("{}.plist", service.label));
    let job = format!("gui/501/{}", service.label);
    let mut loaded = false;
    let mut manage = |action| {
        Manager::Launchd(501)
            .manage(&service, action, &dir, |program, args| {
                assert_eq!(program, "/bin/launchctl");
                match args {
                    ["print", label] if *label == job => {
                        return Ok(loaded.then(|| "  state = running\n".into()));
                    }
                    ["bootout", label] if *label == job && loaded => loaded = false,
                    ["bootstrap", "gui/501", path] if Path::new(path) == file && !loaded => {
                        loaded = true
                    }
                    ["kickstart", "-k", label] if *label == job && loaded => (),
                    _ => panic!("unexpected launchd invocation: {args:?}"),
                }
                Ok(None)
            })
            .unwrap()
    };
    assert_eq!(manage(Action::Install)["running"], true);
    let plist = fs::read_to_string(&file).unwrap();
    assert!(plist.contains("<string>/srv/demo &amp; docs/tuki</string>"));
    assert!(plist.contains("<string>/tmp/cli 10% $host</string><string>serve</string>"));
    assert_eq!(manage(Action::Restart)["running"], true);
    assert_eq!(manage(Action::Stop)["running"], false);
    assert_eq!(manage(Action::Status)["running"], false);
    assert_eq!(manage(Action::Start)["running"], true);
    assert_eq!(manage(Action::Uninstall)["installed"], false);
    assert!(!file.exists());
    fs::remove_dir(dir).unwrap();
}

#[test]
fn task_arguments_are_literals_and_path_cannot_inject_unit_fields() {
    assert!(Service::new("/bin/cli", "/tmp/a\nExecStart=fake", "/bin").is_err());
    let service =
        Service::new(r"C:\O'Neil\tuki.exe", r"C:\a'; write 'b%TEMP%", r"C:\tools").unwrap();
    let cmd = windows::command(&service, Action::Install).unwrap();
    let args = cmd
        .get_envs()
        .find_map(|(k, v)| (k == "TUKI_TASK_ARGUMENTS").then_some(v))
        .flatten()
        .unwrap()
        .to_str()
        .unwrap();
    let data: Value = serde_json::from_str(args).unwrap();
    assert_eq!(data["path"], service.path);
    assert_eq!(data["exe"], service.exe);
    assert_eq!(data["profile"], service.profile);
    let management = cmd.get_args().last().unwrap().to_str().unwrap();
    assert!(!management.contains(&service.profile));
    assert!(management.contains("-LogonType Interactive -RunLevel Limited"));
}

#[cfg(windows)]
#[test]
fn task_scheduler_script_starts_stops_restarts_and_removes_the_expected_job() {
    let service = Service::new(r"C:\Tuki\tuki.exe", r"C:\demo's project", r"C:\tools").unwrap();
    let cmd = windows::command(&service, Action::Install).unwrap();
    let script = cmd.get_args().last().unwrap().to_str().unwrap();
    // Replace every scheduler command before parsing the script. A missing
    // mock cannot reach the real service manager.
    let script = script.replace("-ScheduledTask", "-FakeTask");
    let mocked = format!(
        r#"
$ErrorActionPreference = 'Stop'
function Get-FakeTask {{ return $script:job }}
function New-FakeTaskAction {{ param($Execute, $Argument)
    if (-not $Argument.Contains('& $cfg.exe --data-dir $cfg.profile serve')) {{ throw 'missing launch' }}
    if ($Argument.Contains('demo')) {{ throw 'unescaped profile' }}
    return $Argument
}}
function New-FakeTaskTrigger {{ return 'trigger' }}
function New-FakeTaskPrincipal {{ return 'principal' }}
function New-FakeTaskSettingsSet {{ return 'settings' }}
function Register-FakeTask {{ param($TaskName,$Description,$Action)
    if (-not $Action -or -not $TaskName.StartsWith($env:TUKI_TASK_NAME)) {{ throw 'invalid job' }}
    $script:job = @{{Description=$Description; State='Ready'}}
}}
function Stop-FakeTask {{ $script:job.State='Ready'; $script:stops++ }}
function Start-FakeTask {{ $script:job.State='Running'; $script:starts++ }}
function Unregister-FakeTask {{ $script:job=$null }}
$manage = {{
{script}
}}
foreach ($op in @('install', 'status', 'restart', 'stop', 'start', 'uninstall')) {{
    $env:TUKI_TASK_ACTION = $op
    & $manage
}}
if ($script:starts -ne 3 -or $script:stops -ne 3) {{ throw 'wrong operation count' }}
"#
    );
    let output = Command::new(cmd.get_program())
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            &mocked,
        ])
        .envs(cmd.get_envs().map(|(k, v)| (k, v.unwrap())))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let states: Vec<Value> = String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(states.len(), 6);
    for (value, running) in states.iter().zip([true, true, true, false, true, false]) {
        assert_eq!(value["running"], running);
    }
    assert_eq!(states[5]["installed"], false);
}
