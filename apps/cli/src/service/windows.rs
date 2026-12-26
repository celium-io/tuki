use super::*;

// Keep caller input out of the management script. The task runs hidden under
// the installing user's interactive account, without storing a password.
const MANAGE: &str = r#"
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$name = $env:TUKI_TASK_NAME + '-' + $identity.User.Value
$action = $env:TUKI_TASK_ACTION
$account = $identity.Name
function Get-TukiTask {
    $task = Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue
    if ($task -and $task.Description -cne $env:TUKI_TASK_OWNER) {
        throw 'The service belongs to another installation.'
    }
    return $task
}
$task = Get-TukiTask
if ($action -eq 'install') {
    if ($task) { throw 'A service already exists for this profile.' }
    # Pass paths as data. Task Scheduler expands %variables% and PowerShell
    # interprets both ASCII and typographic quotes in a command string.
    $payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:TUKI_TASK_ARGUMENTS))
    $arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -Command "$cfg = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(''' + $payload + ''')) | ConvertFrom-Json; $env:PATH=$cfg.path; & $cfg.exe --data-dir $cfg.profile serve; exit $LASTEXITCODE"'
    $program = New-ScheduledTaskAction -Execute (Join-Path $PSHOME 'powershell.exe') -Argument $arguments
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
    $user = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    $null = Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $program -Trigger $trigger -Principal $user -Settings $settings -Description $env:TUKI_TASK_OWNER
    $task = Get-TukiTask
}
if (-not $task -and $action -notin @('status', 'uninstall')) {
    throw 'Run tuki service install first.'
}
if ($task -and $action -in @('stop', 'uninstall', 'restart') -and $task.State -in @('Running', 'Queued')) {
    $null = Stop-ScheduledTask -InputObject $task
    $end = [DateTime]::UtcNow.AddSeconds(15)
    do {
        if ([DateTime]::UtcNow -ge $end) { throw 'Timed out stopping the Tuki service.' }
        Start-Sleep -Milliseconds 100
        $task = Get-TukiTask
    } while ($task.State -in @('Running', 'Queued'))
}
if ($task -and $action -eq 'uninstall') {
    Unregister-ScheduledTask -InputObject $task -Confirm:$false
}
if ($action -in @('install', 'start', 'restart')) {
    try {
        $null = Start-ScheduledTask -InputObject $task
    } catch {
        if ($action -eq 'install') {
            Unregister-ScheduledTask -InputObject $task -Confirm:$false
        }
        throw
    }
}
$task = Get-TukiTask
@{service=$name; installed=[bool]$task; running=($task.State -eq 'Running')} | ConvertTo-Json -Compress
"#;

pub(super) fn command(service: &Service, action: Action) -> Result<Command> {
    let action = match action {
        Action::Install => "install",
        Action::Status => "status",
        Action::Start => "start",
        Action::Stop => "stop",
        Action::Restart => "restart",
        Action::Uninstall => "uninstall",
    };
    let mut command = Command::new(
        std::path::PathBuf::from(env::var_os("SystemRoot").unwrap_or_default())
            .join(r"System32\WindowsPowerShell\v1.0\powershell.exe"),
    );
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            MANAGE,
        ])
        .env("TUKI_TASK_NAME", &service.label)
        .env("TUKI_TASK_OWNER", &service.owner)
        .env("TUKI_TASK_ACTION", action);
    if action == "install" {
        command.env(
            "TUKI_TASK_ARGUMENTS",
            serde_json::to_string(&serde_json::json!({
                "path":service.path, "exe":service.exe, "profile":service.profile
            }))?,
        );
    }
    Ok(command)
}

#[cfg(windows)]
pub(super) fn manage(service: &Service, action: Action) -> Result<Value> {
    let output = command(service, action)?
        .output()
        .context("Cannot start Windows PowerShell")?;
    ensure!(
        output.status.success(),
        "Task Scheduler failed: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(serde_json::from_slice(&output.stdout)?)
}
