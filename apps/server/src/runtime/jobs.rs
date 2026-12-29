//! One admission queue per server. Only the process waiter owns a running slot.
use super::{Result, uuid, viewers::resources};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{Notify, oneshot, watch};
use tuki_protocol::{JobResource, JobWait, ManagedJob};

use JobResource::{Heavy, Light, Performance};

/// Recognize direct invocations only. Never interpret a shell program or inspect its environment.
pub(crate) fn classify<'a>(
    program: &str,
    mut args: impl Iterator<Item = &'a str> + Clone,
) -> JobResource {
    let name = program
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let name = name
        .strip_suffix(".exe")
        .or_else(|| name.strip_suffix(".cmd"))
        .unwrap_or(&name);
    let task = |s: &str| match s.rsplit(':').next() {
        Some("bench" | "benchmark" | "perf" | "performance") => Performance,
        Some("build" | "test" | "verify" | "check" | "e2e" | "coverage" | "mutations") => Heavy,
        _ => Light,
    };
    if args.clone().any(|arg| {
        matches!(
            arg,
            "--watch" | "--watchAll" | "--watch=true" | "--watchAll=true"
        )
    }) {
        return Light;
    }
    let first = args.next().unwrap_or_default();
    match (name, first) {
        ("cargo", "bench") => Performance,
        ("go", "test")
            if args
                .clone()
                .any(|a| a == "-bench" || a.starts_with("-bench=")) =>
        {
            Performance
        }
        // Vitest defaults to watch mode in a PTY, even with a file filter.
        ("vitest", "watch" | "") => Light,
        ("vitest", "run") => Heavy,
        ("vitest", _) => {
            let once = std::iter::once(first)
                .chain(args)
                .any(|arg| matches!(arg, "--run" | "--run=true" | "--watch=false" | "--no-watch"));
            match (once, first) {
                (false, _) => Light,
                (true, "bench") => Performance,
                (true, _) => Heavy,
            }
        }
        ("cargo", "build" | "test" | "check" | "clippy") => Heavy,
        ("cargo", "nextest") if args.next() == Some("run") => Heavy,
        ("node", "--test") | ("pytest" | "jest", _) | ("go" | "dotnet", "test" | "build") => Heavy,
        ("npm" | "pnpm" | "yarn" | "bun", "run") => task(args.next().unwrap_or_default()),
        ("pnpm" | "yarn" | "bun", _) | ("npm", "test") => task(first),
        ("moon", "run") => {
            let mut result = Light;
            for arg in args
                .take_while(|a| *a != "--")
                .filter(|a| !a.starts_with('-'))
            {
                match task(arg) {
                    Performance => return Performance,
                    Heavy => result = Heavy,
                    Light => {}
                }
            }
            result
        }
        _ => Light,
    }
}

struct Entry {
    terminal: Option<String>,
    job: ManagedJob,
    ready: Option<oneshot::Sender<()>>,
    queued: Instant,
}

#[derive(Default)]
struct State {
    entries: Vec<Entry>,
    checking: bool,
    revision: u64,
}

pub struct Jobs {
    state: Mutex<State>,
    wake: Notify,
    pub(super) changed: watch::Sender<u64>,
}

pub(crate) struct Ticket {
    jobs: Arc<Jobs>,
    id: String,
    ready: oneshot::Receiver<()>,
}

impl Ticket {
    pub(crate) fn id(&self) -> &str {
        &self.id
    }

    pub(crate) fn started(&self) {
        let mut state = self.jobs.state.lock().unwrap();
        if let Some(entry) = state.entries.iter_mut().find(|e| e.job.id == self.id) {
            entry.job.running = true;
            self.jobs.publish(&mut state);
        }
    }

    pub(crate) fn admitted(&mut self) -> bool {
        self.ready.try_recv().is_ok()
    }
    pub(crate) async fn wait(&mut self) -> Result<()> {
        (&mut self.ready).await?;
        Ok(())
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        let mut state = self.jobs.state.lock().unwrap();
        state.entries.retain(|e| e.job.id != self.id);
        self.jobs.publish(&mut state);
        self.jobs.wake.notify_one();
    }
}

struct Capacity {
    limit: usize,
    pressure: Option<JobWait>,
}

impl Capacity {
    fn measured(cpus: usize, cpu: Option<f32>, available: u64, total: u64) -> Self {
        Self {
            limit: cpus.max(1),
            pressure: if available < (total / 10).max(1024 * 1024 * 1024) {
                Some(JobWait::Memory)
            } else {
                match cpu {
                    None => Some(JobWait::Capacity),
                    Some(load) if load >= 85. => Some(JobWait::Cpu),
                    _ => None,
                }
            },
        }
    }
}

impl State {
    fn admit(&mut self, capacity: Capacity) -> bool {
        let mut active = 0;
        let mut exclusive = None;
        let mut only_active: Option<&str> = None;
        let mut first_waiting = None;
        let mut changed = false;
        for entry in &mut self.entries {
            if entry.ready.is_some() {
                // Explain the same decision that admits the job. Later jobs cannot
                // pass the first waiter, even when capacity remains.
                let waiting = if let Some(id) = exclusive.or(first_waiting) {
                    Some(JobWait::Job(String::from(id)))
                } else if entry.job.resource == Performance && active != 0 {
                    Some(only_active.map_or(JobWait::EarlierJobs, |id| JobWait::Job(id.to_owned())))
                } else if active >= capacity.limit {
                    Some(JobWait::Slots)
                } else if active != 0 || entry.queued.elapsed() < Duration::from_secs(10) {
                    capacity.pressure.clone()
                } else {
                    None
                };
                if entry.job.waiting != waiting {
                    entry.job.waiting = waiting;
                    changed = true;
                }
                if entry.job.waiting.is_some() {
                    first_waiting.get_or_insert(entry.job.id.as_str());
                    continue;
                }
                changed = true;
                let _ = entry.ready.take().unwrap().send(());
            }
            only_active = (active == 0).then_some(entry.job.id.as_str());
            active += 1;
            if entry.job.resource == Performance {
                exclusive = Some(entry.job.id.as_str());
            }
        }
        changed
    }
}

impl Default for Jobs {
    fn default() -> Self {
        Self {
            state: Mutex::default(),
            wake: Notify::new(),
            changed: watch::channel(0).0,
        }
    }
}

impl Jobs {
    pub(super) fn thread_ids(&self) -> std::collections::HashSet<String> {
        self.state
            .lock()
            .unwrap()
            .entries
            .iter()
            .filter_map(|entry| entry.job.thread_id.clone())
            .collect()
    }

    fn publish(&self, state: &mut State) {
        state.revision += 1;
        self.changed.send_modify(|seq| *seq += 1);
    }

    pub(super) fn patch(&self, previous: &mut Option<u64>) -> Option<Vec<ManagedJob>> {
        let state = self.state.lock().unwrap();
        if *previous == Some(state.revision) {
            return None;
        }
        *previous = Some(state.revision);
        Some(state.entries.iter().map(|e| e.job.clone()).collect())
    }

    pub(crate) fn enqueue(
        self: &Arc<Self>,
        resource: JobResource,
        label: String,
        thread_id: Option<String>,
        workflow_id: Option<String>,
        terminal: Option<&str>,
    ) -> Result<Ticket> {
        let mut state = self.state.lock().unwrap();
        if terminal.is_some()
            && state
                .entries
                .iter()
                .any(|e| e.terminal.as_deref() == terminal)
        {
            return Err("This terminal already has a managed job.".into());
        }
        if state.entries.len() >= 256 {
            return Err("Too many managed jobs. Try again later.".into());
        }
        let id = uuid();
        let (tx, ready) = oneshot::channel();
        state.entries.push(Entry {
            terminal: terminal.map(str::to_owned),
            job: ManagedJob {
                id: id.clone(),
                resource,
                label,
                thread_id,
                workflow_id,
                running: false,
                waiting: None,
            },
            ready: Some(tx),
            queued: Instant::now(),
        });
        self.publish(&mut state);
        if !state.checking {
            state.checking = true;
            tokio::spawn(self.clone().schedule());
        }
        Ok(Ticket {
            jobs: self.clone(),
            id,
            ready,
        })
    }

    async fn schedule(self: Arc<Self>) {
        loop {
            let capacity = match resources::capacity().await {
                Ok(report) => Capacity::measured(
                    std::thread::available_parallelism().map_or(1, usize::from),
                    report.host.cpu,
                    report.total_memory.saturating_sub(report.host.memory),
                    report.total_memory,
                ),
                Err(_) => Capacity {
                    limit: 1,
                    pressure: None,
                },
            };
            {
                let mut state = self.state.lock().unwrap();
                if state.admit(capacity) {
                    self.publish(&mut state);
                }
                if state.entries.iter().all(|e| e.ready.is_none()) {
                    state.checking = false;
                    return;
                }
            }
            tokio::select! {
                _ = self.wake.notified() => {},
                _ = tokio::time::sleep(Duration::from_secs(1)) => {},
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direct_commands_only() {
        for (cmd, expected) in [
            ("cargo build --release", Heavy),
            ("cargo nextest run", Heavy),
            ("moon run root:verify docs:performance", Performance),
            ("moon run web:start -- test", Light),
            ("cargo bench", Performance),
            ("go test -bench=.", Performance),
            ("vitest watch", Light),
            ("vitest app.test.ts", Light),
            ("vitest --coverage", Light),
            ("vitest run app.test.ts", Heavy),
            ("vitest --run", Heavy),
            ("vitest bench", Light),
            ("vitest bench --run", Performance),
            ("vitest bench --run --watch", Light),
            ("node --test --watch", Light),
            ("pnpm test --watch", Light),
            ("pnpm.cmd run test", Heavy),
            ("echo cargo test", Light),
            ("node --test suite", Heavy),
            ("node server.js", Light),
            ("sh -c cargo test", Light),
            ("npm run dev", Light),
        ] {
            let mut words = cmd.split_whitespace();
            assert_eq!(classify(words.next().unwrap(), words), expected, "{cmd}");
        }
    }

    #[test]
    fn pressure_parallelism_exclusion_and_progress() {
        let mut state = State::default();
        for resource in [Heavy, Heavy, Heavy, Performance, Heavy] {
            state.entries.push(Entry {
                terminal: None,
                job: ManagedJob {
                    id: uuid(),
                    thread_id: None,
                    workflow_id: None,
                    label: "Check".into(),
                    resource,
                    running: false,
                    waiting: None,
                },
                ready: Some(oneshot::channel().0),
                queued: Instant::now(),
            });
        }
        let gib = 1 << 30;
        let idle = || Capacity::measured(2, Some(12.), 6 * gib, 8 * gib);
        let busy = || Capacity::measured(8, Some(95.), 6 * gib, 8 * gib);
        let running = |s: &State| s.entries.iter().filter(|e| e.ready.is_none()).count();
        assert!(state.admit(busy()));
        assert_eq!(running(&state), 0);
        assert_eq!(state.entries[0].job.waiting, Some(JobWait::Cpu));
        assert_eq!(
            state.entries[1].job.waiting,
            Some(JobWait::Job(state.entries[0].job.id.clone()))
        );
        assert!(!state.admit(busy()));
        assert!(state.admit(Capacity::measured(8, Some(1.), gib, 32 * gib)));
        assert_eq!(state.entries[0].job.waiting, Some(JobWait::Memory));
        assert_eq!(running(&state), 0);
        assert!(state.admit(idle()));
        assert_eq!(running(&state), 2);
        assert_eq!(state.entries[2].job.waiting, Some(JobWait::Slots));
        state.entries.remove(0);
        assert!(state.admit(busy()));
        assert_eq!(running(&state), 1);
        assert_eq!(state.entries[1].job.waiting, Some(JobWait::Cpu));
        assert!(state.admit(idle()));
        assert_eq!(state.entries[2].job.waiting, Some(JobWait::EarlierJobs));
        state.entries.remove(0);
        assert!(state.admit(idle()));
        assert_eq!(running(&state), 1);
        assert_eq!(
            state.entries[1].job.waiting,
            Some(JobWait::Job(state.entries[0].job.id.clone()))
        );
        state.entries.remove(0);
        assert!(state.admit(idle()));
        assert_eq!(running(&state), 1);
        assert!(!state.admit(idle()));
        state.entries.remove(0);
        state.entries[0].queued -= Duration::from_secs(12);
        assert!(state.admit(busy()));
        assert_eq!(running(&state), 1);
    }
}
