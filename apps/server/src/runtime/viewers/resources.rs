//! Sample for resource requests and while managed jobs wait. Process arguments, paths and environments never enter the report.
use crate::runtime::{Data, Hub, Result, Viewer};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tuki_protocol::{HostResources, ResourceReading};

impl Viewer {
    pub(super) async fn host_resources(&mut self, hub: &Hub, root: &str) -> Result<HostResources> {
        let roots = {
            let data = hub.data.lock().await;
            self.process_roots(&data, root)?
        };
        let mut readings = read(roots.clone()).await?;
        self.check_connected()?;
        // Re-check after sampling. Never charge a closed process to a new session.
        let current = {
            let data = hub.data.lock().await;
            self.process_roots(&data, root)?
        };
        for (pid, owner) in roots {
            if current.get(&pid) != Some(&owner) {
                readings.threads.remove(&owner);
            }
        }
        Ok(readings)
    }

    fn process_roots(&self, data: &Data, root: &str) -> Result<HashMap<u32, String>> {
        let project = data
            .folder(root)
            .and_then(|f| f.id.as_ref())
            .ok_or("Unknown project.")?;
        if data
            .threads
            .get(&self.selected)
            .is_none_or(|t| t.meta.workspace != root || t.meta.fields["archived"] == true)
        {
            return Err("Working folder changed.".into());
        }
        let mut roots = HashMap::new();
        for (id, t) in &data.threads {
            if t.meta.fields["archived"] == true
                || data.folder(&t.meta.workspace).and_then(|f| f.id.as_ref()) != Some(project)
            {
                continue;
            }
            for pid in t.processes.ids() {
                roots.insert(pid, id.clone());
            }
            for terminal in self
                .terminals
                .values()
                .filter(|term| term.thread.as_ref() == Some(id))
            {
                if let Some(pid) = terminal.live_pid() {
                    roots.insert(pid, id.clone());
                }
            }
        }
        Ok(roots)
    }
}

struct Sample {
    sys: System,
    taken: Instant,
    warm: bool,
    processes: Option<Instant>,
    process_warm: bool,
}
static SAMPLE: Mutex<Option<Sample>> = Mutex::new(None);

fn snapshot(roots: HashMap<u32, String>) -> Result<HostResources> {
    let mut cached = SAMPLE.lock().map_err(|_| "Host sampling unavailable.")?;
    if cached.as_ref().is_none_or(|s| {
        let interval = if s.warm {
            Duration::from_secs(1)
        } else {
            sysinfo::MINIMUM_CPU_UPDATE_INTERVAL
        };
        s.taken.elapsed() >= interval
    }) {
        let warm = cached
            .as_ref()
            .is_some_and(|s| s.taken.elapsed() < Duration::from_secs(15));
        if !warm {
            *cached = Some(Sample {
                sys: System::new()?,
                taken: Instant::now(),
                warm: false,
                processes: None,
                process_warm: false,
            });
        }
        let s = cached.as_mut().ok_or("Host sampling unavailable.")?;
        s.sys.refresh_memory();
        s.sys.refresh_cpu_usage();
        s.warm = warm;
        s.taken = Instant::now();
    }
    let s = cached.as_mut().ok_or("Host sampling unavailable.")?;
    // A viewer without terminals may have refreshed the host alone.
    if !roots.is_empty()
        && s.processes
            .is_none_or(|at| at.elapsed() >= Duration::from_secs(1))
    {
        s.process_warm = s
            .processes
            .is_some_and(|at| at.elapsed() < Duration::from_secs(15));
        s.sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing()
                .without_tasks()
                .with_cpu()
                .with_memory(),
        );
        s.processes = Some(Instant::now());
    }
    let sys = &s.sys;
    let host = ResourceReading {
        cpu: s.warm.then(|| sys.global_cpu_usage()),
        memory: sys.used_memory(),
    };
    let mut report = HostResources {
        host,
        total_memory: sys.total_memory(),
        gpu: None,
        threads: Default::default(),
    };
    // Only a terminal opened for this thread and its descendants can be charged to it.
    if !roots.is_empty() {
        for (&pid, p) in sys.processes() {
            let mut current = pid;
            for _ in 0..64 {
                if let Some(thread) = roots.get(&current.as_u32()) {
                    let r = report
                        .threads
                        .entry(thread.clone())
                        .or_insert(ResourceReading {
                            cpu: s.process_warm.then_some(0.),
                            memory: 0,
                        });
                    r.memory += p.memory();
                    if let Some(total) = &mut r.cpu {
                        *total += p.cpu_usage() / sys.cpus().len().max(1) as f32;
                    }
                    break;
                }
                let Some(parent) = sys.process(current).and_then(sysinfo::Process::parent) else {
                    break;
                };
                if parent == current
                    || parent == Pid::from_u32(0)
                    || sys
                        .process(parent)
                        .is_none_or(|ancestor| ancestor.start_time() > p.start_time())
                {
                    break;
                }
                current = parent;
            }
        }
    }
    Ok(report)
}

async fn gpu() -> Option<u32> {
    #[cfg(windows)]
    let file = std::path::Path::new(r"C:\Windows\System32\nvidia-smi.exe");
    #[cfg(not(windows))]
    let file = std::path::Path::new("/usr/bin/nvidia-smi");
    if !file.is_file() {
        return None;
    }
    let mut cmd = tokio::process::Command::new(file);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.args([
        "--query-gpu=utilization.gpu",
        "--format=csv,noheader,nounits",
    ])
    .kill_on_drop(true);
    let result = tokio::time::timeout(Duration::from_secs(1), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !result.status.success() {
        return None;
    }
    std::str::from_utf8(&result.stdout)
        .ok()?
        .lines()
        .filter_map(|v| v.trim().parse::<u32>().ok().filter(|n| *n <= 100))
        .max()
}

/// Scheduling needs a CPU interval even on a cold server. Do not start a GPU utility.
pub(in crate::runtime) async fn capacity() -> Result<HostResources> {
    let report = tokio::task::spawn_blocking(|| snapshot(HashMap::new())).await??;
    if report.host.cpu.is_some() {
        return Ok(report);
    }
    tokio::time::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL).await;
    tokio::task::spawn_blocking(|| snapshot(HashMap::new())).await?
}

async fn read(roots: HashMap<u32, String>) -> Result<HostResources> {
    let mut report = tokio::task::spawn_blocking(move || snapshot(roots)).await??;
    static GPU: tokio::sync::Mutex<Option<(Instant, Option<u32>)>> =
        tokio::sync::Mutex::const_new(None);
    let mut cached = GPU.lock().await;
    report.gpu = if let Some((at, value)) = *cached
        && at.elapsed() < Duration::from_secs(1)
    {
        value
    } else {
        let value = gpu().await;
        *cached = Some((Instant::now(), value));
        value
    };
    Ok(report)
}
