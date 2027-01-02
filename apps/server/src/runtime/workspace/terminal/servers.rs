//! Only descendants of a live terminal in this viewer can be offered.
//! Never signal a process by a PID observed in the system listener table.
use super::{Result, Viewer};
use std::net::SocketAddr;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tuki_protocol::{DevelopmentServer, ServerAction};

struct Listener {
    socket: SocketAddr,
    process: u32,
    started: u64,
    owner: Option<u32>,
}

fn listeners(roots: &[u32]) -> Result<Vec<Listener>> {
    if roots.is_empty() {
        return Ok(Vec::new());
    }
    let sockets = listeners::get_all().map_err(|_| "Could not inspect listening ports.")?;
    let mut processes = System::new()?;
    processes.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().without_tasks(),
    );
    let mut rows = vec![];
    for socket in sockets {
        if socket.protocol != listeners::Protocol::TCP
            || socket.state != listeners::SocketState::Listen
            || !(socket.socket.ip().is_loopback() || socket.socket.ip().is_unspecified())
        {
            continue;
        }
        let pid = socket.process.pid;
        let mut current = processes.process(Pid::from_u32(pid));
        let started = current.map_or(0, sysinfo::Process::start_time);
        let mut owner = None;
        for _ in 0..64 {
            let Some(process) = current else { break };
            if roots.contains(&process.pid().as_u32()) {
                owner = Some(process.pid().as_u32());
                break;
            }
            current = process
                .parent()
                .and_then(|id| processes.process(id))
                .filter(|parent| parent.start_time() <= process.start_time());
        }
        rows.push(Listener {
            socket: socket.socket,
            process: pid,
            started,
            owner,
        });
    }
    Ok(rows)
}

fn matches(socket: SocketAddr, address: SocketAddr) -> bool {
    socket.port() == address.port()
        && (socket.ip() == address.ip()
            || (socket.ip().is_unspecified() && (socket.is_ipv6() || address.is_ipv4())))
}

pub(super) async fn owns(pid: Option<u32>, addresses: Vec<SocketAddr>) -> bool {
    let Some(pid) = pid else { return false };
    tokio::task::spawn_blocking(move || {
        let Ok(rows) = listeners(&[pid]) else {
            return false;
        };
        let mut found = false;
        for row in rows {
            if addresses.iter().any(|addr| matches(row.socket, *addr)) {
                if row.owner != Some(pid) {
                    return false;
                }
                found = true;
            }
        }
        found
    })
    .await
    .unwrap_or(false)
}

impl Viewer {
    pub(in crate::runtime) async fn development_servers(
        &mut self,
        thread: &str,
        action: ServerAction,
    ) -> Result<Vec<DevelopmentServer>> {
        let roots = self
            .terminals
            .values()
            .filter(|t| t.thread.as_deref() == Some(thread))
            .filter_map(|t| t.live_pid())
            .collect::<Vec<_>>();
        let listeners = tokio::task::spawn_blocking(move || listeners(&roots)).await??;
        self.check_connected()?;
        let mut servers = vec![];
        for row in &listeners {
            let Some(owner) = row.owner else { continue };
            let Some((id, t)) = self
                .terminals
                .iter()
                .find(|(_, t)| t.thread.as_deref() == Some(thread) && t.live_pid() == Some(owner))
            else {
                continue;
            };
            let mut addr = row.socket;
            if addr.ip().is_unspecified() {
                addr.set_ip(if addr.is_ipv4() {
                    std::net::Ipv4Addr::LOCALHOST.into()
                } else {
                    std::net::Ipv6Addr::LOCALHOST.into()
                });
            }
            if listeners
                .iter()
                .any(|other| matches(other.socket, addr) && other.owner != Some(owner))
            {
                continue;
            }
            servers.push(DevelopmentServer {
                terminal: id.clone(),
                run: t.run.clone(),
                address: format!("http://{addr}/"),
                root: t.root.clone(),
                process: row.process,
                started: row.started.to_string(),
            });
        }
        servers.sort_by(|a, b| a.address.cmp(&b.address));
        match action {
            ServerAction::List => Ok(servers),
            ServerAction::Open { server } if servers.contains(&server) => Ok(vec![server]),
            ServerAction::Stop { server } if servers.contains(&server) => {
                // Retain the output route until the actual exit frame reaches the viewer.
                let terminal = self
                    .terminals
                    .get_mut(&server.terminal)
                    .ok_or("Terminal closed.")?;
                terminal.interrupt_verification();
                // The cloned Windows PTY killer can return an error on success.
                // Verify completion through the original child's wait handle.
                let _ = terminal.killer.kill();
                let master = terminal.master.clone();
                tokio::time::timeout(std::time::Duration::from_secs(5), async move {
                    while master.lock().unwrap().is_some() {
                        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
                    }
                })
                .await
                .map_err(|_| "The terminal has not stopped. Refresh the server list.")?;
                terminal.pid = None;
                Ok(vec![])
            }
            _ => Err("The server changed. Refresh the server list.".into()),
        }
    }
}
