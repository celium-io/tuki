use super::{files::text, *};
use std::collections::BTreeMap;
use tuki_protocol::{ContextImport, ContextPreview, ContextUnifier};

pub(super) struct Source {
    pub row: ContextImport,
    pub project: Option<String>,
    pub path: PathBuf,
    pub hash: String,
    bundle_hash: String,
}

impl Source {
    pub fn relative(&self) -> String {
        let folder = scope_dir(self.project.as_deref());
        format!(
            "{folder}/imports/{}-{}.md",
            self.row.kind.to_ascii_lowercase(),
            self.row.id
        )
    }
    fn body(&self, homes: &Homes) -> Result<String> {
        let mut body = text(&self.path)?.ok_or(STALE)?;
        if self.row.kind == "Instructions" {
            body = body.replace(&homes.block(), "");
        }
        let mut redacted = body.clone();
        agent_tools::secrets::redact_text(&mut redacted, 0, &mut 0);
        if redacted != body || body.contains("PRIVATE KEY-----") {
            return Err("Remove credentials before sharing a context.".into());
        }
        Ok(body)
    }
    pub fn checked_body(&self, homes: &Homes) -> Result<String> {
        let body = self.body(homes)?;
        if digest(&body) != self.hash {
            return Err(STALE.into());
        }
        Ok(body)
    }
    pub fn preview(&self, homes: &Homes) -> Result<ContextPreview> {
        let mut body = self.checked_body(homes)?;
        let truncated = body.len() > 262144;
        body.truncate(body.floor_char_boundary(262144));
        Ok(ContextPreview {
            text: body,
            truncated,
        })
    }
}

pub(super) struct Review {
    pub homes: Homes,
    pub previous: Option<String>,
    pub state: State,
    pub sources: Vec<Source>,
    pub revision: String,
    pub warnings: Vec<String>,
    pub projects: BTreeMap<String, String>,
    refresh_only: bool,
}

impl Review {
    pub fn view(self) -> ContextUnifier {
        let enabled = !self.state.agents.is_empty();
        let homes = self.homes;
        ContextUnifier {
            enabled,
            agents: if enabled {
                (self.state.agents.into_iter())
                    .filter(|agent| homes.supports(agent))
                    .collect()
            } else {
                (homes.profiles().filter(|p| p.active))
                    .map(|p| p.id.to_owned())
                    .collect()
            },
            accounts: (homes.accounts.iter().filter(|a| a.active))
                .map(|a| a.id.clone())
                .chain(homes.sessions.iter().cloned())
                .collect(),
            automatic: !enabled || self.state.automatic,
            revision: self.revision,
            items: self.sources.into_iter().map(|s| s.row).collect(),
            directory: homes.root.display().to_string(),
            warnings: self.warnings,
        }
    }

    pub fn load(mut homes: Homes) -> Result<Self> {
        let previous = text(&homes.manifest())?;
        let mut state = State::parse(previous.as_deref())?;
        state.check_owner(&homes)?;
        homes.keep_positions(&state.accounts);
        // Stop detaches links and instruction blocks. Refreshing an approved
        // copy changes only its output hash, not what the user agreed to detach.
        // Preview and Sync still check the full manifest in scan().
        let outputs = std::mem::take(&mut state.outputs);
        let revision = digest(&serde_json::to_string(&state)?);
        state.outputs = outputs;
        Ok(Self {
            homes,
            previous,
            state,
            sources: vec![],
            revision,
            warnings: vec![],
            projects: BTreeMap::new(),
            refresh_only: false,
        })
    }

    fn global_skills(&mut self) -> Result<()> {
        let review = self;
        let roots = (review.homes.owner().into_iter())
            .chain(
                (review.homes.accounts.iter().filter(|a| a.active))
                    .map(|a| a.folder.join("skills")),
            )
            .collect::<Vec<_>>();
        for skill in skills::scan(&roots, &mut review.warnings) {
            review.add(
                skill.path.join("SKILL.md"),
                None,
                "Skill",
                Some((skill.name, skill.hash)),
            )?;
        }
        let mut names = BTreeMap::new();
        for source in &review.sources {
            *names.entry(source.row.name.to_lowercase()).or_insert(0) += 1;
        }
        for source in &mut review.sources {
            if names[&source.row.name.to_lowercase()] > 1 {
                source.row.blocked = true;
                source.row.detail =
                    "Multiple skill folders have this name. Rename one and refresh.".into();
            }
        }
        Ok(())
    }

    pub fn scan(mut self, folders: &[ProjectFolder], refresh_only: bool) -> Result<Self> {
        self.refresh_only = refresh_only;
        let mut review = self;
        if !refresh_only {
            review.global_skills()?;
        }
        review.documents(None)?;
        for folder in folders.iter().filter(|f| f.id.is_some()) {
            let id = folder.id.as_deref().unwrap();
            if refresh_only && !review.state.projects.contains(id) {
                continue;
            }
            if review.sources.len() >= 2048 {
                break;
            }
            let dir = match projects::existing_context_dir(id) {
                Ok(dir) => dir,
                Err(_) => {
                    review.warnings.push(format!(
                        "Skipped inaccessible project context for {}.",
                        folder.name
                    ));
                    continue;
                }
            };
            if folder.primary
                && let Some(dir) = dir
            {
                for (file, kind) in [
                    ("instructions.md", "Instructions"),
                    ("memory.md", "Memory"),
                    ("notes.md", "Note"),
                ] {
                    let path = dir.join(file);
                    if path.symlink_metadata().is_ok() {
                        review.add(path, Some(folder), kind, None)?;
                    }
                }
            }
            review.documents(Some(folder))?;
        }
        review.sources.sort_by(|a, b| a.row.id.cmp(&b.row.id));
        review.sources.dedup_by(|a, b| a.row.id == b.row.id);
        if review.sources.len() >= 2048 {
            review
                .warnings
                .push("Showing the first 2,048 contexts. Other sources were skipped.".into());
        }
        let mut hash = Sha256::new();
        hash.update(review.previous.as_deref().unwrap_or_default());
        hash.update(serde_json::to_vec(&review.projects)?);
        hash.update(serde_json::to_vec(&review.homes.owner())?);
        hash.update(serde_json::to_vec(&review.homes.sessions)?);
        for account in &review.homes.accounts {
            hash.update(serde_json::to_vec(&(account, account.active))?);
        }
        for source in &mut review.sources {
            let row = &mut source.row;
            row.selected = !row.blocked && review.state.items.contains(&row.id);
            hash.update(serde_json::to_vec(&row)?);
            hash.update(&source.hash);
            hash.update(&source.bundle_hash);
        }
        if refresh_only {
            return Ok(review);
        }
        if (review.homes.accounts.iter()).any(|a| a.active && !a.folder.is_dir()) {
            review.warnings.push(
                "An account's folder is missing. Restore it, or remove the account in Agent Providers."
                    .into(),
            );
        }
        if (review.homes.accounts.iter()).any(|a| !a.active && review.state.agents.contains(&a.id))
        {
            review.warnings.push(
                "A shared account was removed. Sync to remove its links and Tuki section.".into(),
            );
        }
        for (_, path) in review.homes.instructions() {
            hash.update(serde_json::to_vec(&text(&path).unwrap_or_default())?);
        }
        if review.state.items.len() > review.sources.iter().filter(|s| s.row.selected).count() {
            review.warnings.push("Some previously shared sources are missing or in conflict. Sync to remove them from the active index.".into());
        }
        review.sources.sort_by(|a, b| {
            (&a.row.scope, &a.row.kind, &a.row.name).cmp(&(&b.row.scope, &b.row.kind, &b.row.name))
        });
        review.revision.push('.');
        review
            .revision
            .push_str(&URL_SAFE_NO_PAD.encode(hash.finalize()));
        Ok(review)
    }

    fn documents(&mut self, folder: Option<&ProjectFolder>) -> Result<()> {
        let project = if let Some(folder) = folder {
            let Ok(root) = dunce::canonicalize(&folder.root) else {
                return Ok(());
            };
            let id = folder.id.as_ref().ok_or(STALE)?;
            self.projects.insert(root.display().to_string(), id.clone());
            Some(root)
        } else {
            None
        };
        let folders: Vec<_> = (self.homes.profiles().filter(|p| p.active))
            .map(|p| (p.is_claude(), p.folder.as_path()))
            .collect();
        let (entries, limited) = discovery::import_sources(&folders, project.as_deref());
        if limited {
            self.warnings
                .push("Some context folders exceeded the scan limit.".into())
        }
        for entry in entries {
            let Some(path) = entry.path.map(PathBuf::from) else {
                continue;
            };
            let kind = match entry.source.as_str() {
                "Rule" => "Rule",
                "User note" => "Note",
                "User" => "Instructions",
                "Project" if project.as_ref().is_some_and(|p| path.starts_with(p)) => {
                    "Instructions"
                }
                _ => "Memory",
            };
            self.add(path, folder, kind, None)?;
        }
        if let Some(root) = project
            && !self.refresh_only
        {
            let roots = [root.join(".agents/skills"), root.join(".claude/skills")];
            for skill in skills::scan(&roots, &mut self.warnings) {
                self.add(
                    skill.path.join("SKILL.md"),
                    folder,
                    "Skill",
                    Some((skill.name, skill.hash)),
                )?;
            }
        }
        Ok(())
    }

    fn add(
        &mut self,
        path: PathBuf,
        folder: Option<&ProjectFolder>,
        kind: &str,
        skill: Option<(String, String)>,
    ) -> Result<()> {
        if self.sources.len() >= 2048 {
            return Ok(());
        }
        let project = folder.and_then(|f| f.id.clone());
        let id = digest(&serde_json::to_string(&(&project, &path))?);
        if self.refresh_only && !self.state.items.contains(&id) {
            return Ok(());
        }
        let (name, bundle_hash) = skill.unwrap_or_else(|| {
            (
                path.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                String::new(),
            )
        });
        let mut source = Source {
            row: ContextImport {
                id,
                name,
                kind: kind.into(),
                scope: folder.map_or("Global", |f| &f.name).to_owned(),
                source: path.display().to_string(),
                selected: false,
                blocked: false,
                detail: String::new(),
            },
            project,
            path,
            hash: String::new(),
            bundle_hash,
        };
        match source.body(&self.homes) {
            Ok(body) if body.trim().is_empty() => return Ok(()),
            Ok(body) if kind != "Skill" => {
                source.hash = digest(&body);
                let relative = source.relative();
                let dest = self.homes.root.join(&relative);
                match text(&dest) {
                    Err(_) => {
                        source.row.blocked = true;
                        source.row.detail =
                            "The library copy is linked, inaccessible or too large.".into();
                    }
                    Ok(Some(copy)) if source.hash != digest(&copy) => {
                        if self.state.outputs.get(&relative) != Some(&digest(&copy)) {
                            source.row.blocked = true;
                            source.row.detail =
                                "The library copy was edited. Reconcile it with the source before syncing.".into();
                        } else {
                            source.row.detail =
                                "Source changed. Sync to refresh the library copy.".into();
                        }
                    }
                    _ => {}
                }
                if source.project.is_none() && kind == "Memory" && !source.row.blocked {
                    source
                        .row
                        .detail
                        .push_str(" Codex memory can include more than one project.");
                }
            }
            Ok(body) => {
                source.hash = digest(&body);
                source.row.detail = if folder.is_some() {
                    "Only this project's index will reference the skill."
                } else {
                    "Linked folder. Changes to the whole skill are live."
                }
                .into()
            }
            Err(_) => {
                source.row.blocked = true;
                source.row.detail =
                    "Check for a link, credential, unreadable file or unsupported size.".into();
            }
        }
        self.sources.push(source);
        Ok(())
    }
}

#[test]
fn preview_rejects_a_skill_replaced_after_the_scan() -> Result<()> {
    use std::fs;
    let dir = std::env::temp_dir().join(format!("tuki-preview-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&dir)?;
    let home = dunce::canonicalize(dir)?;
    let homes = Homes {
        root: home.join("contexts"),
        claude: home.join(".claude"),
        codex: home.join(".codex"),
        home: home.clone(),
        sessions: vec![],
        accounts: vec![],
    };
    let folder = homes.claude.join("skills/outline");
    fs::create_dir_all(&folder)?;
    let skill = folder.join("SKILL.md");
    fs::write(&skill, "First draft")?;
    let review = Review::load(homes)?.scan(&[], false)?;
    let source = &review.sources[0];
    assert_eq!(source.preview(&review.homes)?.text, "First draft");
    fs::write(skill, "Replacement")?;
    assert!(matches!(source.preview(&review.homes), Err(error) if error.to_string() == STALE));
    fs::remove_dir_all(home)?;
    Ok(())
}
