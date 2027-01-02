//! The CLI supervises executables. The API owns profiles, agents and authorization.
mod agents;
mod host;
mod network;
mod service;
mod update;

use anyhow::{Context, Result, bail, ensure};
use clap::{Parser, Subcommand};
use qrcode::{QrCode, render::unicode};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::{self, IsTerminal, Write},
    path::{Path, PathBuf},
};
use tuki_protocol::{
    HostAction, HostSettings, PairedDevice, PhoneAction, PhoneSettings, ProjectList,
    WorkspaceCommand as Cmd,
};

const VERSION: &str = match option_env!("TUKI_BUILD_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

#[derive(Parser)]
#[command(name="tuki", version=VERSION, about="Open Tuki locally or administer a private host")]
struct Cli {
    /// Use a specific profile instead of TUKI_DATA_DIR or the desktop default.
    #[arg(long, global = true)]
    data_dir: Option<PathBuf>,
    /// Print machine-readable results. Pairing output contains a one-time secret.
    #[arg(long, global = true)]
    json: bool,
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Run in the foreground without opening a window.
    Serve(network::Options),
    // This subprocess observes the launcher pipe while Tailscale owns its foreground mapping.
    #[command(hide = true)]
    TailnetProxy { https: u16 },
    /// Configure a project, agent, remote access and optional background service.
    Setup {
        /// Read setup answers from a trusted pipe instead of an interactive terminal.
        #[arg(long)]
        stdin: bool,
    },
    /// Show the current server and paired origin without credentials.
    Status,
    /// Check the runtime, active profile and private network configuration.
    Doctor,
    /// Issue a single-use, five-minute link. Keep this terminal private.
    Pair {
        /// Pair a browser on this computer, without remote access.
        #[arg(long, conflicts_with = "terminal")]
        local: bool,
        /// Grant workspace access including file changes and Git to a trusted browser.
        #[arg(long)]
        workspace: bool,
        /// Also allow a shell on this host.
        #[arg(long, requires = "workspace")]
        terminal: bool,
    },
    /// List or revoke paired devices.
    #[command(subcommand)]
    Devices(Device),
    /// Manage links between computers on a private network (preview, TUKI_LINKED_HOSTS=1).
    #[command(subcommand)]
    Hosts(LinkedHost),
    /// List or register trusted project folders.
    #[command(subcommand)]
    Projects(Project),
    /// Manage ACP adapters under your own OS account.
    #[command(subcommand)]
    Agents(agents::Action),
    /// Manage a background host for the current user.
    #[command(subcommand)]
    Service(service::Action),
    /// Upgrade a stopped installation from a verified release archive.
    Update(update::Options),
}

#[derive(Subcommand)]
enum Device {
    List,
    Revoke { id: String },
}

#[derive(Subcommand)]
enum LinkedHost {
    /// List incoming grants and outgoing links without credentials.
    List,
    /// Set this computer's display name.
    Rename { name: String },
    /// Share project names, paths and thread titles. Keep the one-use link private.
    Invite {
        /// Allow conversations, approvals, workspace edits and Git changes. No terminal.
        #[arg(long)]
        control: bool,
        /// Let the other desktop pair and revoke clients on this host.
        #[arg(long)]
        manage_clients: bool,
    },
    /// Paste the private link from the other computer when prompted.
    Link {
        /// Read one link from a trusted pipe.
        #[arg(long)]
        stdin: bool,
    },
    /// Remove an outgoing link using the ID and revision from hosts list.
    Unlink { id: String, revision: String },
    /// End another computer's access using its grant ID from hosts list.
    Revoke { id: String },
}

impl LinkedHost {
    fn action(self, machine: bool) -> Result<HostAction> {
        Ok(match self {
            Self::List => HostAction::List,
            Self::Rename { name } => HostAction::Rename { name },
            Self::Invite {
                control,
                manage_clients,
            } => {
                ensure!(
                    machine || io::stdout().is_terminal(),
                    "Host invitations are private. Use a terminal or explicitly request --json."
                );
                if manage_clients {
                    HostAction::InviteManager { control }
                } else if control {
                    HostAction::InviteControl
                } else {
                    HostAction::Invite
                }
            }
            Self::Link { stdin } => {
                ensure!(
                    stdin || io::stdin().is_terminal(),
                    "Use a private terminal or hosts link --stdin."
                );
                if !stdin {
                    eprint!("Paste the private host link (visible in this terminal): ");
                    io::stderr().flush()?;
                }
                let mut invitation = String::new();
                io::stdin().read_line(&mut invitation)?;
                ensure!(!invitation.trim().is_empty(), "Missing host invitation.");
                HostAction::Link {
                    invitation: invitation.trim().to_owned(),
                }
            }
            Self::Unlink { id, revision } => HostAction::Unlink { id, revision },
            Self::Revoke { id } => HostAction::Revoke { id },
        })
    }
}

#[derive(Subcommand)]
enum Project {
    List,
    Add {
        path: PathBuf,
        /// Choose the enabled agent for this project's first conversation.
        #[arg(long)]
        agent: Option<String>,
    },
}

fn ask(prompt: &str) -> Result<String> {
    eprint!("{prompt} ");
    io::stderr().flush()?;
    let mut answer = String::new();
    ensure!(io::stdin().read_line(&mut answer)? > 0, "Setup cancelled.");
    Ok(answer.trim().to_owned())
}

#[test]
fn older_servers_cannot_confirm_a_revocation() {
    let result = check_revocation(&json!({"devices":[]}), "devices");
    assert!(
        result
            .unwrap_err()
            .to_string()
            .contains("Cannot confirm revocation")
    );
}

fn check_revocation(reply: &Value, group: &str) -> Result<()> {
    match reply["revoked"].as_bool() {
        Some(true) => Ok(()),
        Some(false) => bail!(
            "Nothing revoked. Check the full ID with tuki {group} list. Access may already have ended."
        ),
        None => bail!("Cannot confirm revocation. Check tuki {group} list and the server version."),
    }
}

enum Output {
    Status,
    Invitation,
    Pair,
    Hosts,
    Devices,
    Doctor,
    Added,
    Service,
    Projects,
    Agents,
    Json,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    server_version: String,
    pid: u32,
    origin: Option<String>,
    warning: Option<String>,
    browser: bool,
}

#[derive(serde::Deserialize)]
struct ServiceStatus {
    service: String,
    installed: bool,
    running: bool,
}

#[derive(serde::Deserialize)]
struct Agent {
    id: String,
    name: String,
    version: String,
    enabled: bool,
}

fn display(output: Output, value: &Value, machine: bool) -> Result<()> {
    render(&mut io::stdout().lock(), output, value, machine)
}

fn render(out: &mut impl Write, output: Output, value: &Value, machine: bool) -> Result<()> {
    if machine {
        writeln!(out, "{value}")?;
        return Ok(());
    }
    match output {
        Output::Invitation => {
            let invitation = value["invitation"]
                .as_str()
                .context("Missing host invitation")?;
            let access = value["access"]
                .as_str()
                .context("Missing invitation access")?;
            writeln!(
                out,
                "{access} · one use · expires in five minutes\n{invitation}"
            )?;
        }
        Output::Pair => {
            let url = value["url"].as_str().context("Missing pairing URL")?;
            if let Ok(qr) = QrCode::new(url) {
                writeln!(
                    out,
                    "{}",
                    qr.render::<unicode::Dense1x2>()
                        .light_color(unicode::Dense1x2::Light)
                        .dark_color(unicode::Dense1x2::Dark)
                        .build()
                )?;
            }
            writeln!(
                out,
                "{} access · one use · expires in five minutes\n{url}",
                value["access"].as_str().unwrap_or_default()
            )?;
        }
        Output::Status => {
            let status = Status::deserialize(value)?;
            writeln!(
                out,
                "Tuki {} is running (PID {})",
                status.server_version, status.pid
            )?;
            writeln!(
                out,
                "Remote access  {}",
                status.origin.as_deref().unwrap_or("Off")
            )?;
            if let Some(warning) = status.warning {
                writeln!(out, "Warning  {warning}")?;
            }
            if status.browser {
                writeln!(out, "Run tuki to open the local workspace.")?;
            }
            if status.origin.is_some() {
                writeln!(
                    out,
                    "Run tuki pair in another terminal to connect a trusted device."
                )?;
            }
        }
        Output::Hosts => show_hosts(out, HostSettings::deserialize(value)?)?,
        Output::Devices => show_devices(out, &PhoneSettings::deserialize(value)?.devices)?,
        Output::Doctor => show_doctor(out, value)?,
        Output::Added => writeln!(out, "Added project {}", label(&value["added"]))?,
        Output::Service => {
            let service = ServiceStatus::deserialize(value)?;
            let state = if !service.installed {
                "not installed"
            } else if service.running {
                "running"
            } else {
                "stopped"
            };
            writeln!(out, "Service {}  {state}", clean(&service.service))?;
        }
        Output::Projects => {
            let ProjectList { projects, .. } = ProjectList::deserialize(value)?;
            writeln!(out, "Projects ({})", projects.len())?;
            for project in projects {
                writeln!(out, "  {}", clean(&project))?;
            }
        }
        Output::Agents => {
            let agents = Vec::<Agent>::deserialize(value)?;
            writeln!(out, "Agents ({})", agents.len())?;
            for agent in agents {
                let enabled = if agent.enabled { "Enabled" } else { "Disabled" };
                writeln!(
                    out,
                    "  {}  {}  {}  {enabled}",
                    clean(&agent.id),
                    clean(&agent.name),
                    clean(&agent.version)
                )?;
            }
        }
        Output::Json => writeln!(out, "{}", serde_json::to_string_pretty(value)?)?,
    }
    Ok(())
}

#[test]
fn human_output_follows_the_command_even_with_unrelated_fields() {
    let reply = json!({"projects":["Example"],"url":"unexpected","invitation":"unexpected"});
    let mut out = vec![];
    render(&mut out, Output::Projects, &reply, false).unwrap();
    assert_eq!(out, b"Projects (1)\n  Example\n");
    out.clear();
    assert!(render(&mut out, Output::Status, &reply, false).is_err());
    assert!(render(&mut out, Output::Agents, &reply, false).is_err());
    assert!(
        render(
            &mut out,
            Output::Invitation,
            &json!({"links":[],"grants":[]}),
            false
        )
        .is_err()
    );
    for output in [Output::Hosts, Output::Devices, Output::Service] {
        assert!(render(&mut out, output, &reply, false).is_err());
    }
    assert!(out.is_empty());
    render(&mut out, Output::Projects, &reply, true).unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&out).unwrap(), reply);
}

fn label(value: &Value) -> String {
    clean(value.as_str().unwrap_or_default())
}

fn clean(value: &str) -> String {
    value.replace(
        |c: char| c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'),
        " ",
    )
}

fn access(control: bool, manage_clients: Option<bool>) -> &'static str {
    match (control, manage_clients == Some(true)) {
        (true, true) => "Control and manage clients",
        (false, true) => "View and manage clients",
        (true, false) => "Control",
        (false, false) => "View only",
    }
}

fn show_hosts(out: &mut impl Write, settings: HostSettings) -> Result<()> {
    writeln!(
        out,
        "This computer  {}",
        clean(settings.name.as_deref().unwrap_or("Unnamed"))
    )?;
    if settings.unreachable == Some(true) {
        writeln!(
            out,
            "Removed here. Revoke access on the other computer when it is available."
        )?;
    }
    writeln!(out, "Outgoing links ({})", settings.links.len())?;
    for link in settings.links {
        writeln!(
            out,
            "  {}  {}  {}  {}\n    ID {}  Revision {}",
            clean(&link.name),
            access(link.control, link.manage_clients),
            label(&json!(link.status)),
            clean(&link.origin),
            clean(&link.id),
            clean(&link.revision)
        )?;
    }
    writeln!(out, "Incoming grants ({})", settings.grants.len())?;
    for grant in settings.grants {
        let status = if grant.connected {
            "Connected"
        } else {
            "Offline"
        };
        writeln!(
            out,
            "  {}  {}  {status}  ID {}",
            clean(&grant.name),
            access(grant.control, grant.manage_clients),
            clean(&grant.id)
        )?;
    }
    Ok(())
}

fn show_devices(out: &mut impl Write, devices: &[PairedDevice]) -> Result<()> {
    writeln!(out, "Paired devices ({})", devices.len())?;
    for device in devices {
        let access = if device.terminal == Some(true) {
            "Workspace and terminal"
        } else if device.workspace == Some(true) {
            "Workspace"
        } else {
            "Companion"
        };
        writeln!(
            out,
            "  {}  {access}  {}  ID {}",
            clean(&device.name),
            if device.online == Some(true) {
                "Online"
            } else {
                "Offline"
            },
            clean(&device.id)
        )?;
        if let Some(expires) = device.expires
            && let Ok(date) = jiff::Timestamp::from_millisecond(expires)
        {
            writeln!(out, "    Browser access expires {date}")?;
        }
    }
    Ok(())
}

fn show_doctor(out: &mut impl Write, value: &Value) -> Result<()> {
    writeln!(out, "Tuki {}", label(&value["version"]))?;
    writeln!(out, "Profile  {}", label(&value["profile"]))?;
    writeln!(out, "Runtime  Available")?;
    if let Some(check) = value["browserLibraries"].as_str() {
        writeln!(out, "Browser  {check}")?;
    }
    writeln!(
        out,
        "Web app  {}",
        if value["web"] == true {
            "Available"
        } else {
            "Missing"
        }
    )?;
    writeln!(
        out,
        "Configured origin  {}",
        value["configuredOrigin"].as_str().unwrap_or("Off")
    )?;
    if let Some(detail) = value["server"]["detail"].as_str() {
        writeln!(out, "Server  {detail}")?;
    } else {
        render(out, Output::Status, &value["server"], false)?;
    }
    Ok(())
}

fn project_root(path: &Path) -> Result<String> {
    let path = dunce::canonicalize(path).context("Choose an existing project folder")?;
    ensure!(path.is_dir(), "Choose a directory.");
    Ok(path.to_str().context("Invalid project path")?.to_owned())
}

async fn add(host: &host::Server, root: String, provider: Option<String>) -> Result<Value> {
    host.request(Cmd::AddRoot {
        root: root.clone(),
        provider,
    })
    .await?;
    Ok(json!({"added":root}))
}

async fn setup(dir: &Path) -> Result<(Output, Value)> {
    let _lock = update::running_lock()?;
    let folder = ask("Trusted project directory (Enter to skip):")?;
    let root = (!folder.is_empty())
        .then(|| project_root(Path::new(&folder)))
        .transpose()?;
    let agent = agents::prompt()?;
    let options = network::prompt()?;
    let install = ask("Start automatically as your user? [y/N]")?.eq_ignore_ascii_case("y");
    {
        let mut host = host::Host::start(dir, None).await?;
        let result: Result<()> = async {
            let provider = agent
                .as_ref()
                .and_then(agents::Action::id)
                .map(str::to_owned);
            if let Some(action) = agent {
                agents::run(&host.server, action).await?;
            }
            if let Some(root) = root {
                add(&host.server, root, provider).await?;
            }
            options.save(dir)
        }
        .await;
        host.stop().await;
        result?;
    }
    if install {
        return Ok((
            Output::Service,
            service::run(service::Action::Install, dir)?,
        ));
    }
    Ok((Output::Json, json!({"configured":true,"next":"tuki serve"})))
}

async fn run(cli: Cli) -> Result<()> {
    let dir = match cli.data_dir.or_else(|| {
        std::env::var_os("TUKI_DATA_DIR")
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
    }) {
        Some(path) => std::path::absolute(path)?,
        None => dirs::config_dir()
            .context("Missing configuration directory")?
            .join(tuki_protocol::PROFILE_VENDOR)
            .join(tuki_protocol::PROFILE_NAME),
    };
    let (output, value) = match cli.command {
        Some(Command::TailnetProxy { https }) => return network::serve_proxy(https).await,
        Some(Command::Serve(options)) => return host::run(&dir, options, false, cli.json).await,
        None => return host::run(&dir, network::Options::default(), true, cli.json).await,
        Some(Command::Setup { stdin }) => {
            ensure!(
                stdin || io::stdin().is_terminal(),
                "Use an interactive terminal or setup --stdin."
            );
            setup(&dir).await?
        }
        Some(Command::Service(action)) => (Output::Service, service::run(action, &dir)?),
        Some(Command::Update(options)) => (Output::Json, update::run(options)?),
        Some(Command::Doctor) => (Output::Doctor, host::doctor(&dir).await?),
        Some(cmd) => {
            let server = host::Server::connect(&dir).await?;
            match cmd {
                Command::Status => (Output::Status, server.status().await?),
                Command::Projects(Project::Add { path, agent }) => (
                    Output::Added,
                    add(&server, project_root(&path)?, agent).await?,
                ),
                Command::Projects(Project::List) => {
                    (Output::Projects, server.request(Cmd::Projects).await?)
                }
                Command::Agents(action) => (Output::Agents, agents::run(&server, action).await?),
                Command::Devices(Device::List) => {
                    (Output::Devices, server.devices(PhoneAction::List).await?)
                }
                Command::Hosts(command) => {
                    let action = command.action(cli.json)?;
                    let access = match action {
                        HostAction::InviteManager { control } => Some(access(control, Some(true))),
                        HostAction::Invite => {
                            Some("View only · all project paths and thread titles")
                        }
                        HostAction::InviteControl => Some(
                            "Control · the computer and its paired devices can read chats, send prompts and approve actions. Workspace viewers can edit files and commit changes. No terminal.",
                        ),
                        _ => None,
                    };
                    let revoke = matches!(action, HostAction::Revoke { .. });
                    let mut reply = server.request(Cmd::Hosts { action }).await?;
                    if revoke {
                        check_revocation(&reply, "hosts")?;
                    }
                    if let Some(access) = access {
                        reply["access"] = json!(access);
                    }
                    (
                        if access.is_some() {
                            Output::Invitation
                        } else {
                            Output::Hosts
                        },
                        reply,
                    )
                }
                Command::Devices(Device::Revoke { id }) => {
                    let reply = server.devices(PhoneAction::Revoke { id }).await?;
                    check_revocation(&reply, "devices")?;
                    (Output::Devices, reply)
                }
                Command::Pair {
                    local,
                    workspace,
                    terminal,
                } => {
                    ensure!(
                        cli.json || io::stdout().is_terminal(),
                        "Pairing links are private. Use an interactive terminal or explicitly request --json."
                    );
                    let action = if local {
                        PhoneAction::PairLocal
                    } else if workspace {
                        PhoneAction::PairWorkspace { terminal }
                    } else {
                        PhoneAction::Pair
                    };
                    let data = server.devices(action).await?;
                    let origin = data["origin"].as_str().context("Remote access is off")?;
                    let pair = data["pair"].as_str().context("Missing pairing code")?;
                    let access = if terminal {
                        "Workspace and terminal"
                    } else if workspace || local {
                        "Workspace"
                    } else {
                        "Companion"
                    };
                    (
                        Output::Pair,
                        json!({"url":format!("{origin}/#pair={pair}"),"access":access,"expiresIn":300}),
                    )
                }
                _ => bail!("Unsupported command"),
            }
        }
    };
    display(output, &value, cli.json)
}

#[tokio::main]
async fn main() -> std::process::ExitCode {
    let cli = Cli::parse();
    let machine = cli.json;
    if let Err(error) = run(cli).await {
        if machine {
            eprintln!("{}", host::machine_error(&error));
        } else {
            eprintln!("tuki: {error:#}");
        }
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}
