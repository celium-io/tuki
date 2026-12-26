use super::{
    BTreeMap, BTreeSet, Changes, END, Homes, Link, PathBuf, Result, Review, STALE, START, State,
    catalog, digest, files, projects, scope_dir, skills, text,
};
use std::{fmt::Write, fs, io::ErrorKind};

impl Link {
    fn path(&self, homes: &Homes) -> Result<PathBuf> {
        let roots = homes.skills();
        let target = roots.get(self.root).ok_or(STALE)?;
        if self.name.starts_with('.')
            || self.name.ends_with('.')
            || self.name.is_empty()
            || !self
                .name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            || !roots.iter().any(|p| p.join(&self.name) == self.source)
        {
            return Err(STALE.into());
        }
        files::directory(target, false)?;
        Ok(target.join(&self.name))
    }
}

impl State {
    fn publish(
        &mut self,
        changes: &mut Changes,
        homes: &Homes,
        relative: String,
        body: String,
    ) -> Result<()> {
        let path = homes.root.join(&relative);
        let old = text(&path)?;
        if let Some(old) = &old
            && *old != body
            && self.outputs.get(&relative) != Some(&digest(old))
        {
            return Err("A library file was edited. Reconcile the file before syncing.".into());
        }
        self.outputs.insert(relative, digest(&body));
        changes.write(path, old, Some(body));
        Ok(())
    }

    fn save(&self, mut changes: Changes, review: Review) -> Result<()> {
        let manifest = serde_json::to_string(self)?;
        if manifest.len() > 2_097_152 {
            return Err("Too many managed contexts.".into());
        }
        changes.write(review.homes.manifest(), review.previous, Some(manifest));
        if projects::library(true)? != review.homes.root {
            return Err(STALE.into());
        }
        changes.commit()
    }

    fn instructions(
        &mut self,
        review: &Review,
        changes: &mut Changes,
        warnings: &mut Vec<String>,
    ) -> Result<()> {
        let block = review.homes.block();
        let mut wanted = BTreeSet::new();
        for profile in review.homes.profiles() {
            if !self.agents.contains(profile.id) {
                continue;
            }
            let mut slot = profile.slot;
            if !profile.is_claude() {
                let over = text(&profile.folder.join("AGENTS.override.md"))?.unwrap_or_default();
                if !over.replace(&block, "").trim().is_empty() {
                    slot += 1;
                }
            }
            wanted.insert(slot);
        }
        for (slot, path) in review.homes.instructions() {
            let owned = review.state.blocks.get(&slot);
            let include = wanted.contains(&slot);
            if !include && owned.is_none() {
                continue;
            }
            let original = match text(&path) {
                Ok(body) => body,
                Err(_) if !include => {
                    warnings.push("An inaccessible instruction file was left untouched. Check its Tuki section.".into());
                    continue;
                }
                Err(e) => return Err(e),
            };
            let body = original.as_deref().unwrap_or_default();
            let intact = owned.is_some() && body.matches(&block).count() == 1;
            if include {
                if intact {
                    self.blocks.insert(slot, owned.copied().unwrap_or(false));
                } else if body.contains(START) || body.contains(END) {
                    return Err("An instruction file already has an edited or unrecognized Tuki section. Review it before syncing.".into());
                } else {
                    self.blocks.insert(slot, original.is_none());
                    changes.write(path, original.clone(), Some(format!("{body}{block}")));
                }
            } else if intact {
                let next = body.replacen(&block, "", 1);
                let remove = next.is_empty() && owned == Some(&true);
                changes.write(path, original, (!remove).then_some(next));
            } else if body.contains(START) || body.contains(END) {
                warnings.push(
                    "An edited Tuki instruction section was left in place. Review it manually."
                        .into(),
                );
            }
        }
        Ok(())
    }

    fn links(
        &mut self,
        review: &Review,
        changes: &mut Changes,
        wanted: BTreeSet<Link>,
        warnings: &mut Vec<String>,
    ) -> Result<()> {
        for link in review.state.links.difference(&wanted) {
            let Ok(path) = link.path(&review.homes) else {
                warnings.push(
                    "Kept an unrecognized or inaccessible link. Review your skill folders.".into(),
                );
                continue;
            };
            if skills::linked(&path, &link.source) {
                changes.detach(path, link.source.clone());
            } else if fs::symlink_metadata(&path).is_ok() {
                warnings.push(format!(
                    "Kept the changed link or folder for {}.",
                    link.name
                ));
            }
        }
        for link in wanted {
            let path = link.path(&review.homes)?;
            if path == link.source {
                continue;
            }
            if skills::existing_target(&path).is_ok_and(|p| p == link.source) {
                if review.state.links.contains(&link) && skills::linked(&path, &link.source) {
                    self.links.insert(link);
                }
                continue;
            }
            if !fs::symlink_metadata(&path).is_err_and(|e| e.kind() == ErrorKind::NotFound) {
                return Err(format!(
                    "Another folder or link already uses {}. Resolve it before syncing.",
                    link.name
                )
                .into());
            }
            changes.attach(path, link.source.clone());
            self.links.insert(link);
        }
        Ok(())
    }
}

impl Review {
    fn copy(
        &self,
        source: &catalog::Source,
        state: &mut State,
        changes: &mut Changes,
    ) -> Result<()> {
        let body = source.checked_body(&self.homes)?;
        state.publish(changes, &self.homes, source.relative(), body)
    }

    // Background refresh may update an approved document only. No new links,
    // instructions, projects or sources can be authorized by a timer.
    pub(super) fn refresh_copies(self) -> Result<()> {
        let mut changes = Changes::default();
        let mut state = State::parse(self.previous.as_deref())?;
        for source in &self.sources {
            if source.row.selected
                && source.row.kind != "Skill"
                && state.outputs.get(&source.relative()) != Some(&source.hash)
            {
                self.copy(source, &mut state, &mut changes)?;
            }
        }
        if state.outputs == self.state.outputs {
            return Ok(());
        }
        state.save(changes, self)
    }

    pub(super) fn apply(
        self,
        items: Vec<String>,
        agents: BTreeSet<String>,
        automatic: bool,
        warnings: &mut Vec<String>,
    ) -> Result<()> {
        let count = items.len();
        let mut state = State {
            owner: (!agents.is_empty()).then(|| self.homes.owner()),
            accounts: if agents.is_empty() {
                vec![]
            } else {
                self.homes.accounts.clone()
            },
            agents,
            automatic,
            items: items.into_iter().collect(),
            outputs: self.state.outputs.clone(),
            ..State::default()
        };
        let selected = self
            .sources
            .iter()
            .filter(|s| !s.row.blocked && state.items.contains(&s.row.id))
            .collect::<Vec<_>>();
        if selected.len() != count {
            return Err(STALE.into());
        }
        state.projects = selected.iter().filter_map(|s| s.project.clone()).collect();
        let mut changes = Changes::default();
        let mut wanted = BTreeSet::new();
        let mut indexes = BTreeMap::new();
        let mut projects = BTreeMap::new();
        if !state.agents.is_empty() {
            indexes.insert(scope_dir(None), String::new());
            // Managed notes remain available even if a working folder is offline.
            for id in &state.projects {
                indexes.insert(scope_dir(Some(id)), String::new());
            }
            for (root, id) in &self.projects {
                if state.projects.contains(id) {
                    projects.insert(root, id);
                }
            }
        }
        for source in selected {
            let scope = scope_dir(source.project.as_deref());
            let index = indexes.get_mut(&scope).ok_or(STALE)?;
            let row = &source.row;
            if row.kind == "Skill" {
                let folder = source.path.parent().ok_or(STALE)?.to_owned();
                if source.project.is_none() {
                    // A custom Codex profile may resolve the OS home independently
                    // of HOME/USERPROFILE. Use its own skill search directory.
                    let chosen = (self.homes.profiles())
                        .filter(|p| state.agents.contains(p.id))
                        .map(|p| p.skills);
                    for root in std::iter::once(3).chain(chosen) {
                        wanted.insert(Link {
                            root,
                            name: row.name.clone(),
                            source: folder.clone(),
                        });
                    }
                    writeln!(
                        index,
                        "- Skill {} — ../skills/{}/SKILL.md",
                        row.name, row.name
                    )?;
                } else {
                    writeln!(index, "- Project skill {} — {}", row.name, row.source)?;
                }
            } else {
                self.copy(source, &mut state, &mut changes)?;
                writeln!(
                    index,
                    "- {} {} — {}",
                    row.kind,
                    serde_json::to_string(&row.name)?,
                    source
                        .relative()
                        .strip_prefix(&format!("{scope}/"))
                        .ok_or(STALE)?
                )?;
            }
        }
        if !state.agents.is_empty() {
            for (dir, list) in indexes {
                let index = format!(
                    "# Shared contexts\n\nRead the instructions and rules that apply to this task. Consult memory and skills as needed. Save new notes in memory.md in this directory.\n\n{list}"
                );
                state.publish(&mut changes, &self.homes, format!("{dir}/INDEX.md"), index)?;
            }
            state.publish(
                &mut changes,
                &self.homes,
                "projects.json".into(),
                serde_json::to_string_pretty(&projects)?,
            )?;
        }
        state.links(&self, &mut changes, wanted, warnings)?;
        state.instructions(&self, &mut changes, warnings)?;
        state.save(changes, self)
    }
}
