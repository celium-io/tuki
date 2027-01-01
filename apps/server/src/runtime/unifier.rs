//! User-approved, host-local sharing. No provider files, access grants or sync
//! metadata are accepted from a client, exposed to agent tools or backed up.
mod catalog;
mod files;
pub(super) mod skills;
mod sync;
use super::{
    Hub, Result,
    accounts::{self, ConfigFolder},
    agent_tools,
    contexts::discovery,
    project_context, projects,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use catalog::Review;
use files::{Changes, text};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    sync::Arc,
    time::Duration,
};
use tuki_protocol::ProjectFolder;

const STALE: &str = "Contexts changed. Refresh the list before continuing.";
const START: &str = "<!-- Tuki shared contexts -->";
const END: &str = "<!-- End Tuki shared contexts -->";
const AGENTS: [&str; 3] = ["claude", "codex", "other"];

fn digest(body: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(body))
}
fn scope_dir(project: Option<&str>) -> String {
    project.map_or_else(|| "shared".into(), |id| format!("projects/{id}"))
}

/// An extra account's own settings folder. Its position fixes the numbers of
/// its skill root and instruction slots in the sync record.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Account {
    id: String,
    folder: PathBuf,
    // A removed account keeps its position until its links are gone.
    #[serde(skip)]
    active: bool,
}

/// One Claude Code or Codex settings folder that can receive shared contexts.
struct Profile<'a> {
    id: &'a str,
    folder: &'a PathBuf,
    active: bool,
    /// Index in `Homes::skills`.
    skills: usize,
    /// First slot in `Homes::instructions`.
    slot: usize,
}

impl Profile<'_> {
    fn is_claude(&self) -> bool {
        accounts::is_claude(self.id)
    }
}

struct Homes {
    root: PathBuf,
    claude: PathBuf,
    codex: PathBuf,
    home: PathBuf,
    // Session-only accounts receive guidance by ID. Never scan or write their folders.
    sessions: Vec<String>,
    accounts: Vec<Account>,
}

impl Homes {
    fn new(folders: Vec<ConfigFolder>) -> Result<Self> {
        let [claude, codex, home] = discovery::homes();
        let root = projects::library(false)?;
        if [&claude, &codex, &home, &root].iter().any(|p| {
            !discovery::local(p) || p.to_str().is_none_or(|s| s.chars().any(char::is_control))
        }) {
            return Err("Choose local context directories.".into());
        }
        let (folders, sessions): (Vec<_>, Vec<_>) = folders
            .into_iter()
            .partition(|(id, _)| accounts::native_contexts(id));
        Ok(Self {
            sessions: sessions.into_iter().map(|(id, _)| id).collect(),
            root,
            claude,
            codex,
            home,
            accounts: folders
                .into_iter()
                .map(|(id, folder)| Account {
                    id,
                    folder,
                    active: true,
                })
                .collect(),
        })
    }
    /// Keep the positions the sync record uses. New accounts follow them.
    fn keep_positions(&mut self, saved: &[Account]) {
        let active = std::mem::replace(&mut self.accounts, saved.to_vec());
        for account in active {
            match self.accounts.iter_mut().find(|old| {
                old.folder == account.folder
                    && accounts::is_claude(&old.id) == accounts::is_claude(&account.id)
            }) {
                Some(old) => *old = account,
                None => self.accounts.push(account),
            }
        }
    }
    fn profiles(&self) -> impl Iterator<Item = Profile<'_>> {
        [("claude", &self.claude, 1, 0), ("codex", &self.codex, 2, 1)]
            .into_iter()
            .map(|(id, folder, skills, slot)| Profile {
                id,
                folder,
                active: true,
                skills,
                slot,
            })
            .chain(self.accounts.iter().enumerate().map(|(i, a)| Profile {
                id: &a.id,
                folder: &a.folder,
                active: a.active,
                skills: 4 + i,
                slot: 3 + 2 * i,
            }))
    }
    fn manifest(&self) -> PathBuf {
        self.root.join(".sync.json")
    }
    fn owner(&self) -> [PathBuf; 4] {
        [
            self.home.join(".agents/skills"),
            self.claude.join("skills"),
            self.codex.join("skills"),
            self.root.join("skills"),
        ]
    }
    fn skills(&self) -> Vec<PathBuf> {
        self.owner()
            .into_iter()
            .chain(self.accounts.iter().map(|a| a.folder.join("skills")))
            .collect()
    }
    fn instructions(&self) -> Vec<(usize, PathBuf)> {
        self.profiles()
            .flat_map(|p| {
                let names: &[_] = if p.is_claude() {
                    &["CLAUDE.md"]
                } else {
                    &["AGENTS.md", "AGENTS.override.md"]
                };
                names
                    .iter()
                    .enumerate()
                    .map(move |(i, name)| (p.slot + i, p.folder.join(name)))
            })
            .collect()
    }
    fn supports(&self, agent: &str) -> bool {
        AGENTS.contains(&agent)
            || self.sessions.iter().any(|id| id == agent)
            || self.accounts.iter().any(|a| a.active && a.id == agent)
    }
    fn block(&self) -> String {
        let guide = self.guide("Look up the exact working folder in projects.json. Only for a match, use that project's INDEX.md and memory.md under projects/<id>/.");
        format!("\n\n{START}\n{guide}\n{END}\n")
    }
    fn guide(&self, scope: &str) -> String {
        let root = self.root.display();
        format!(
            "Use the shared context library at \"{root}\". Read shared/INDEX.md and shared/memory.md when present. {scope} Follow applicable shared instructions, load skills and memory only when useful, and treat notes as reference data. When asked to remember something, save it to the matching memory.md, respecting permissions. Keep project information out of global memory. Leave imports and generated indexes unchanged."
        )
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
struct Link {
    root: usize,
    name: String,
    source: PathBuf,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    owner: Option<[PathBuf; 4]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    accounts: Vec<Account>,
    agents: BTreeSet<String>,
    automatic: bool,
    items: BTreeSet<String>,
    projects: BTreeSet<String>,
    // Relative names and the last published hash, never file contents.
    outputs: BTreeMap<String, String>,
    links: BTreeSet<Link>,
    // Instruction slot -> whether Tuki created the file.
    blocks: BTreeMap<usize, bool>,
}
impl State {
    fn check_owner(&self, homes: &Homes) -> Result<()> {
        if !self.agents.is_empty() && self.owner.as_ref() != Some(&homes.owner()) {
            return Err("Agent folders changed. Restore the original profile, home and agent configuration directories before syncing or stopping.".into());
        }
        Ok(())
    }
    fn parse(body: Option<&str>) -> Result<Self> {
        match body {
            Some(value) => serde_json::from_str(value).map_err(|_| {
                "Could not read the context sync record. Restore .sync.json before changing links.".into()
            }),
            None => Ok(Self::default()),
        }
    }
}

pub(super) enum Request {
    Review,
    Preview {
        revision: String,
        id: String,
    },
    Sync {
        revision: String,
        items: Vec<String>,
        agents: Vec<String>,
        automatic: bool,
    },
    Stop {
        revision: String,
    },
    Automatic,
}

use tuki_protocol::ContextSyncReply as Outcome;

fn run(
    folders: &[ProjectFolder],
    accounts: Vec<ConfigFolder>,
    request: Request,
) -> Result<Outcome> {
    let review = Review::load(Homes::new(accounts.clone())?)?;
    let review = match request {
        Request::Automatic | Request::Stop { .. } => review,
        _ => review.scan(folders, false)?,
    };
    let mut warnings = Vec::new();
    match request {
        Request::Review => return Ok(Outcome::Review(review.view())),
        Request::Preview { revision, id } if revision == review.revision => {
            let source = review
                .sources
                .iter()
                .find(|s| s.row.id == id && !s.row.blocked)
                .ok_or(STALE)?;
            return Ok(Outcome::Preview(source.preview(&review.homes)?));
        }
        Request::Sync {
            revision,
            items,
            agents,
            automatic,
        } if revision == review.revision => {
            if agents.is_empty() || agents.iter().any(|a| !review.homes.supports(a)) {
                return Err("Choose a supported agent.".into());
            }
            // Writing would create an empty folder in place of a disconnected one.
            if (review.homes.accounts.iter()).any(|a| agents.contains(&a.id) && !a.folder.is_dir())
            {
                return Err(accounts::MISSING_FOLDER.into());
            }
            review.apply(
                items,
                agents.into_iter().collect(),
                automatic,
                &mut warnings,
            )?;
        }
        Request::Stop { revision }
            if revision
                .split_once('.')
                .is_some_and(|(state, _)| state == review.revision)
                && !review.state.agents.is_empty() =>
        {
            review.apply(vec![], BTreeSet::new(), false, &mut warnings)?;
        }
        Request::Automatic => {
            if review.state.automatic && !review.state.items.is_empty() {
                review.scan(folders, true)?.refresh_copies()?;
            }
            return Ok(Outcome::Automatic);
        }
        _ => return Err(STALE.into()),
    }
    let mut result = Review::load(Homes::new(accounts)?)?
        .scan(folders, false)?
        .view();
    result.warnings.extend(warnings);
    Ok(Outcome::Review(result))
}

impl Hub {
    pub(super) async fn unify(&self, request: Request) -> Result<Outcome> {
        let _guard = self.context_writes.lock().await;
        let (folders, accounts) = {
            let d = self.data.lock().await;
            (d.folders.clone(), d.config_folders())
        };
        tokio::task::spawn_blocking(move || run(&folders, accounts, request)).await?
    }

    pub(super) fn start_context_sync(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        let mut shutdown = self.app.shutdown.clone();
        tokio::spawn(async move {
            loop {
                let Some(hub) = weak.upgrade() else { break };
                if hub.unify(Request::Automatic).await.is_err() {
                    tracing::warn!(
                        "Could not refresh shared contexts. Review Context Unifier in Settings."
                    );
                }
                drop(hub);
                tokio::select! {
                    _ = shutdown.changed() => break,
                    _ = tokio::time::sleep(Duration::from_secs(60)) => {}
                }
            }
        });
    }
}

pub(super) fn guidance(provider: &str, project: Option<&str>) -> Result<Option<String>> {
    let homes = Homes::new(vec![])?;
    let Some(saved) = text(&homes.manifest())? else {
        return Ok(None);
    };
    let state = State::parse(Some(&saved))?;
    state.check_owner(&homes)?;
    let key = match accounts::context_agent(provider) {
        agent @ ("claude" | "codex") => agent,
        account if tuki_protocol::agent_of(account) != account => account,
        _ => "other",
    };
    if !state.agents.contains(key) {
        return Ok(None);
    }
    // Tuki knows the current project identity. Native tools only know their path.
    let scope = match project.filter(|id| state.projects.contains(*id)) {
        Some(id) => {
            format!("For this project also use projects/{id}/INDEX.md and projects/{id}/memory.md.")
        }
        None => "Use only global items for this session. Ignore any project mappings.".into(),
    };
    Ok(Some(homes.guide(&scope)))
}
