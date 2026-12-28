//! The CLI supervises executables. The API owns profiles, agents and authorization.
mod agents;
mod host;
mod network;
mod service;
mod update;

use anyhow::{Context, Result, bail, ensure};
use clap::{Parser, Subcommand};
use qrcode::{QrCode, render::unicode};
use serde_json::{Value, json};
use std::{
    io::{self, IsTerminal, Write},
    path::{Path, PathBuf},
};
use tuki_protocol::{HostAction, PhoneAction, WorkspaceCommand as Cmd};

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
            Self::Invite { control } => {
                ensure!(
                    machine || io::stdout().is_terminal(),
                    "Host invitations are private. Use a terminal or explicitly request --json."
                );
                if control {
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

fn display(value: &Value, machine: bool) {
    if machine {
        println!("{value}");
    } else if let Some(invitation) = value["invitation"].as_str() {
        println!(
            "{} · one use · expires in five minutes\n{invitation}",
            value["access"]
                .as_str()
                .unwrap_or("Check access before sharing")
        );
    } else if let Some(url) = value["url"].as_str() {
        if let Ok(qr) = QrCode::new(url) {
            println!(
                "{}",
                qr.render::<unicode::Dense1x2>()
                    .light_color(unicode::Dense1x2::Light)
                    .dark_color(unicode::Dense1x2::Dark)
                    .build()
            );
        }
        println!(
            "{} access · one use · expires in five minutes\n{url}",
            value["access"].as_str().unwrap_or_default()
        );
    } else if let Some(version) = value["serverVersion"].as_str() {
        println!("Tuki {version} is running (PID {})", value["pid"]);
        println!(
            "Remote access  {}",
            value["origin"].as_str().unwrap_or("Off")
        );
        if let Some(warning) = value["warning"].as_str() {
            println!("Warning  {warning}");
        }
        if value["browser"] == true {
            println!("Run tuki to open the local workspace.");
        }
        if !value["origin"].is_null() {
            println!("Run tuki pair in another terminal to connect a trusted device.");
        }
    } else if value["links"].is_array() && value["grants"].is_array() {
        show_hosts(value);
    } else if let Some(devices) = value["devices"].as_array() {
        show_devices(devices);
    } else if value["runtime"].is_boolean() && value["server"].is_object() {
        show_doctor(value);
    } else if value["added"].is_string() {
        println!("Added project {}", label(&value["added"]));
    } else if value["service"].is_string() && value["installed"].is_boolean() {
        let state = if value["installed"] != true {
            "not installed"
        } else if value["running"] == true {
            "running"
        } else {
            "stopped"
        };
        println!("Service {}  {state}", label(&value["service"]));
    } else if let Some(projects) = value["projects"].as_array() {
        println!("Projects ({})", projects.len());
        for project in projects {
            println!("  {}", label(project));
        }
    } else if let Some(agents) = value.as_array() {
        println!("Agents ({})", agents.len());
        for agent in agents {
            let enabled = if agent["enabled"] == true {
                "Enabled"
            } else {
                "Disabled"
            };
            println!(
                "  {}  {}  {}  {enabled}",
                label(&agent["id"]),
                label(&agent["name"]),
                label(&agent["version"])
            );
        }
    } else {
        println!("{}", serde_json::to_string_pretty(value).unwrap());
    }
}

fn label(value: &Value) -> String {
    value.as_str().unwrap_or_default().replace(
        |c: char| c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'),
        " ",
    )
}

fn access(row: &Value) -> &'static str {
    if row["control"] == true {
        "Control"
    } else {
        "View only"
    }
}

fn show_hosts(value: &Value) {
    println!(
        "This computer  {}",
        if value["name"].is_null() {
            "Unnamed".to_owned()
        } else {
            label(&value["name"])
        }
    );
    if value["unreachable"] == true {
        println!("Removed here. Revoke access on the other computer when it is available.");
    }
    for (key, title) in [("links", "Outgoing links"), ("grants", "Incoming grants")] {
        let Some(rows) = value[key].as_array() else {
            continue;
        };
        println!("{title} ({})", rows.len());
        for row in rows {
            let name = label(&row["name"]);
            let id = label(&row["id"]);
            if key == "links" {
                println!(
                    "  {name}  {}  {}  {}\n    ID {id}  Revision {}",
                    access(row),
                    label(&row["status"]),
                    label(&row["origin"]),
                    label(&row["revision"])
                );
            } else {
                let status = if row["connected"] == true {
                    "Connected"
                } else {
                    "Offline"
                };
                println!("  {name}  {}  {status}  ID {id}", access(row));
            }
        }
    }
}

fn show_devices(devices: &[Value]) {
    println!("Paired devices ({})", devices.len());
    for device in devices {
        let access = if device["terminal"] == true {
            "Workspace and terminal"
        } else if device["workspace"] == true {
            "Workspace"
        } else {
            "Companion"
        };
        println!(
            "  {}  {access}  ID {}",
            label(&device["name"]),
            label(&device["id"])
        );
        if let Some(expires) = device["expires"].as_i64()
            && let Ok(date) = jiff::Timestamp::from_millisecond(expires)
        {
            println!("    Browser access expires {date}");
        }
    }
}

fn show_doctor(value: &Value) {
    println!("Tuki {}", label(&value["version"]));
    println!("Profile  {}", label(&value["profile"]));
    println!("Runtime  Available");
    if let Some(check) = value["browserLibraries"].as_str() {
        println!("Browser  {check}");
    }
    println!(
        "Web app  {}",
        if value["web"] == true {
            "Available"
        } else {
            "Missing"
        }
    );
    println!(
        "Configured origin  {}",
        value["configuredOrigin"].as_str().unwrap_or("Off")
    );
    if let Some(detail) = value["server"]["detail"].as_str() {
        println!("Server  {detail}");
    } else {
        display(&value["server"], false);
    }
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

async fn setup(dir: &Path) -> Result<Value> {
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
        return service::run(service::Action::Install, dir);
    }
    Ok(json!({"configured":true,"next":"tuki serve"}))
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
    let output = match cli.command {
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
        Some(Command::Service(action)) => service::run(action, &dir)?,
        Some(Command::Update(options)) => update::run(options)?,
        Some(Command::Doctor) => host::doctor(&dir).await?,
        Some(cmd) => {
            let server = host::Server::connect(&dir).await?;
            match cmd {
                Command::Status => server.status().await?,
                Command::Projects(Project::Add { path, agent }) => {
                    add(&server, project_root(&path)?, agent).await?
                }
                Command::Projects(Project::List) => server.request(Cmd::Projects).await?,
                Command::Agents(action) => agents::run(&server, action).await?,
                Command::Devices(Device::List) => server.devices(PhoneAction::List).await?,
                Command::Hosts(command) => {
                    let action = command.action(cli.json)?;
                    let access = match action {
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
                    reply
                }
                Command::Devices(Device::Revoke { id }) => {
                    let reply = server.devices(PhoneAction::Revoke { id }).await?;
                    check_revocation(&reply, "devices")?;
                    reply
                }
                Command::Pair {
                    workspace,
                    terminal,
                } => {
                    ensure!(
                        cli.json || io::stdout().is_terminal(),
                        "Pairing links are private. Use an interactive terminal or explicitly request --json."
                    );
                    let action = if workspace {
                        PhoneAction::PairWorkspace { terminal }
                    } else {
                        PhoneAction::Pair
                    };
                    let data = server.devices(action).await?;
                    let origin = data["origin"].as_str().context("Remote access is off")?;
                    let pair = data["pair"].as_str().context("Missing pairing code")?;
                    let access = if terminal {
                        "Workspace and terminal"
                    } else if workspace {
                        "Workspace"
                    } else {
                        "Companion"
                    };
                    json!({"url":format!("{origin}/#pair={pair}"),"access":access,"expiresIn":300})
                }
                _ => bail!("Unsupported command"),
            }
        }
    };
    display(&output, cli.json);
    Ok(())
}

#[tokio::main]
async fn main() -> std::process::ExitCode {
    let cli = Cli::parse();
    let machine = cli.json;
    if let Err(error) = run(cli).await {
        if machine {
            eprintln!("{}", json!({"error":format!("{error:#}")}));
        } else {
            eprintln!("tuki: {error:#}");
        }
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}
