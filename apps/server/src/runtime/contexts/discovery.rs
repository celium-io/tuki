//! A live skill list takes precedence over read-only local candidates.
use super::Skill;
use crate::storage::Result;
use std::{
    collections::{HashSet, VecDeque},
    env, fs,
    io::Read,
    path::{Component, Path, PathBuf},
};
use tuki_protocol::{ContextCatalog, ContextEntry, ContextPreview, agent_of};

const PREVIEW_BYTES: usize = 256 * 1024;
const MAX_SKILLS: usize = 512;
const MAX_CHECKS: usize = 512;
const MAX_IMPORT_DEPTH: usize = 5;

#[cfg(test)]
mod tests;

/// Paths on the agent machine may be remote, relative, or point to a device.
pub(in crate::runtime) fn local(path: &Path) -> bool {
    path.is_absolute()
        && path.components().all(|part| match part {
            Component::Normal(name) => !name.to_string_lossy().contains(':'),
            Component::RootDir => true,
            Component::Prefix(p) => matches!(p.kind(), std::path::Prefix::Disk(_)),
            _ => false,
        })
}

// Windows canonicalize adds a verbatim prefix. Both display and Claude's
// project directory key use the ordinary absolute path.
fn resolved(path: &Path) -> Option<PathBuf> {
    let target = path.canonicalize().ok()?;
    #[cfg(windows)]
    let target = PathBuf::from(target.to_str()?.strip_prefix(r"\\?\")?);
    local(&target).then_some(target)
}

/// The caller looks up the ID in a fresh catalog before every preview.
pub(super) fn read(entry: &ContextEntry) -> Result<ContextPreview> {
    const UNAVAILABLE: &str = "This context file is unavailable. Refresh the list.";
    const BINARY: &str = "Preview supports UTF-8 text files only.";
    let original = Path::new(entry.path.as_deref().ok_or(UNAVAILABLE)?);
    let path = entry.resolved_path.as_deref().map_or(original, Path::new);
    if entry.id.is_none() || !local(original) || resolved(original).as_deref() != Some(path) {
        return Err(UNAVAILABLE.into());
    }
    let mut bytes = read_bytes(path, PREVIEW_BYTES + 1).ok_or(UNAVAILABLE)?;
    let truncated = bytes.len() > PREVIEW_BYTES;
    bytes.truncate(PREVIEW_BYTES);
    if bytes.contains(&0) {
        return Err(BINARY.into());
    }
    if let Err(e) = str::from_utf8(&bytes) {
        if !truncated || e.error_len().is_some() {
            return Err(BINARY.into());
        }
        bytes.truncate(e.valid_up_to());
    }
    Ok(ContextPreview {
        text: String::from_utf8(bytes).map_err(|_| BINARY)?,
        truncated,
    })
}

fn read_bytes(path: &Path, limit: usize) -> Option<Vec<u8>> {
    if !local(path) || resolved(path).as_deref() != Some(path) || !path.is_file() {
        return None;
    }
    let file = fs::File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() || resolved(path).as_deref() != Some(path) {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(limit as u64).read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

/// Git links the two checkouts in both directions. Do not let an arbitrary
/// project .git file select another repository's private memory folder.
fn linked_main(project: &Path) -> Option<PathBuf> {
    fn pointer(file: &Path, prefix: &str) -> Option<PathBuf> {
        let bytes = read_bytes(file, 4096)?;
        if bytes.len() == 4096 {
            return None;
        }
        let path = Path::new(
            str::from_utf8(&bytes)
                .ok()?
                .trim_end()
                .strip_prefix(prefix)?,
        );
        local(path).then(|| path.to_owned())
    }
    let marker = project.join(".git");
    let link = pointer(&marker, "gitdir: ")?;
    let links = link.parent()?;
    let common = links.parent()?;
    if links.file_name()? != "worktrees"
        || common.file_name()? != ".git"
        || pointer(&link.join("gitdir"), "")? != marker
    {
        return None;
    }
    resolved(common.parent()?)
}

struct Roots {
    home: PathBuf,
    /// Settings folders of every account. A shared skill can live in any of them.
    accounts: Vec<PathBuf>,
    library_skills: Option<PathBuf>,
    claude: PathBuf,
    codex: PathBuf,
    project: PathBuf,
    workspace_alias: Option<PathBuf>,
}

pub(in crate::runtime) fn homes() -> [PathBuf; 3] {
    // Preserve explicit paths, even invalid ones. The unifier must reject them
    // before writing instead of silently targeting another profile.
    let home = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
        .unwrap_or_default();
    let config = |key, default| {
        env::var_os(key)
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(default))
    };
    [
        config("CLAUDE_CONFIG_DIR", ".claude"),
        config("CODEX_HOME", ".codex"),
        home,
    ]
}

pub(super) fn discover(
    provider: &str,
    root: &Path,
    skills: Option<&[Skill]>,
    folders: &[(String, PathBuf)],
) -> ContextCatalog {
    let [mut claude, mut codex, home] = homes();
    let installation = agent_of(provider);
    let mut agent = crate::runtime::accounts::context_agent(installation);
    let accounts = [claude.clone(), codex.clone()]
        .into_iter()
        .chain(
            folders
                .iter()
                .filter(|(id, _)| crate::runtime::accounts::native_contexts(id))
                .map(|(_, folder)| folder.clone()),
        )
        .collect();
    if installation != provider {
        // Never show another account's files for an account that is gone.
        match (agent, folders.iter().find(|(id, _)| id == provider)) {
            ("claude", Some((_, folder))) => claude.clone_from(folder),
            ("codex", Some((_, folder))) => codex.clone_from(folder),
            _ => agent = "",
        }
    }
    let cwd = resolved(root).unwrap_or_else(|| root.into());
    let roots = Roots {
        claude,
        codex,
        home,
        accounts,
        library_skills: crate::runtime::projects::library(false)
            .ok()
            .map(|p| p.join("skills")),
        workspace_alias: (root != cwd && local(root)).then(|| root.to_owned()),
        project: cwd
            .ancestors()
            .find(|dir| dir.join(".git").exists())
            .unwrap_or(&cwd)
            .to_owned(),
    };
    roots.catalog(agent, &cwd, skills)
}

impl Roots {
    fn skill_source(&self, path: &Path) -> Option<&'static str> {
        if !local(path) || path.file_name()? != "SKILL.md" {
            return None;
        }
        if path.starts_with(self.claude.join("plugins"))
            || path.starts_with(self.codex.join("plugins"))
        {
            Some("Plugin")
        } else if self
            .library_skills
            .as_ref()
            .is_some_and(|dir| path.starts_with(dir))
        {
            Some("Tuki")
        } else if path.starts_with(self.home.join(".agents/skills"))
            || self
                .accounts
                .iter()
                .any(|folder| path.starts_with(folder.join("skills")))
        {
            Some("User")
        } else if path.starts_with(&self.project) {
            Some("Project")
        } else {
            None
        }
    }

    fn skill(&self, name: &str, description: &str, path: Option<&str>) -> ContextEntry {
        let original = path.filter(|p| !p.is_empty()).map(Path::new);
        // An agent may report its registered cwd verbatim (including a Windows
        // short path). Only the original spelling can use that alias. Always
        // check the link target against the resolved project and allowed stores.
        let target = original
            .filter(|path| {
                self.skill_source(path).is_some()
                    || self.workspace_alias.as_ref().is_some_and(|alias| {
                        path.starts_with(alias) && local(path) && path.ends_with("SKILL.md")
                    })
            })
            .and_then(resolved)
            .filter(|path| self.skill_source(path).is_some() && path.is_file());
        ContextEntry {
            name: name.into(),
            description: description.into(),
            source: target
                .as_deref()
                .and_then(|p| self.skill_source(p))
                .unwrap_or("Agent")
                .into(),
            path: original.map(|p| p.display().to_string()),
            resolved_path: target
                .as_deref()
                .filter(|p| Some(*p) != original)
                .map(|p| p.display().to_string()),
            id: target.map(|_| String::new()),
        }
    }

    fn local_skills(&self, provider: &str, project_dirs: &[&Path], catalog: &mut ContextCatalog) {
        let shared = self.home.join(".agents").join("skills");
        let synced = shared.join("synced");
        let dirs: Vec<PathBuf> = match provider {
            "codex" => project_dirs
                .iter()
                .map(|dir| dir.join(".agents").join("skills"))
                .chain([
                    shared.clone(),
                    self.codex.join("skills"),
                    self.codex.join("skills").join(".system"),
                ])
                .collect(),
            "claude" => vec![
                self.project.join(".claude").join("skills"),
                self.claude.join("skills"),
            ],
            _ => return,
        };
        let mut remaining = MAX_SKILLS;
        let mut seen = HashSet::new();
        let mut pending: VecDeque<_> = dirs.iter().cloned().collect();
        'dirs: while let Some(dir) = pending.pop_front() {
            if !local(&dir) || resolved(&dir).as_ref() != Some(&dir) {
                continue;
            }
            let Ok(files) = fs::read_dir(&dir) else {
                continue;
            };
            for file in files {
                if remaining == 0 {
                    catalog.limited = true;
                    break 'dirs;
                }
                remaining -= 1;
                let Ok(file) = file else { continue };
                let Ok(name) = file.file_name().into_string() else {
                    continue;
                };
                if name.starts_with('.') {
                    continue;
                }
                // A linked skill may live in the shared store. Never descend
                // through a junction pointing at an unrelated directory.
                let Some(folder) = resolved(&file.path()) else {
                    continue;
                };
                // Synced Codex skills have one account directory above the skill.
                // Only walk those two literal levels, without following links.
                if provider == "codex" && (file.path() == synced || dir == synced) {
                    if folder == file.path() && folder.is_dir() {
                        pending.push_back(folder);
                    }
                    continue;
                }
                if !folder.parent().is_some_and(|p| {
                    p == dir
                        || p == shared
                        || dirs.iter().any(|d| p == d)
                        || self.accounts.iter().any(|a| p == a.join("skills"))
                        || self.library_skills.as_deref() == Some(p)
                }) {
                    continue;
                }
                let path = file.path().join("SKILL.md");
                let entry = self.skill(&name, "", path.to_str());
                if entry.id.is_some() && seen.insert(folder) {
                    catalog.skills.push(entry);
                }
            }
        }
        catalog.skills.sort_by(|a, b| a.name.cmp(&b.name));
    }

    fn catalog(&self, provider: &str, cwd: &Path, skills: Option<&[Skill]>) -> ContextCatalog {
        let project_dirs: Vec<_> = cwd
            .ancestors()
            .take_while(|d| d.starts_with(&self.project))
            .collect();
        let mut catalog = ContextCatalog {
            skills_reported: skills.is_some(),
            ..ContextCatalog::default()
        };
        if let Some(skills) = skills {
            catalog.skills = skills
                .iter()
                .take(MAX_SKILLS)
                .map(|s| self.skill(&s.name, &s.description, s.path.as_deref()))
                .collect();
            catalog.limited = skills.len() > MAX_SKILLS;
        } else {
            self.local_skills(provider, &project_dirs, &mut catalog);
        }
        let mut instructions = Files::default();
        let mut memory = Files::default();
        match provider {
            "codex" => {
                instructions.codex_rules(&self.codex, "User");
                for dir in project_dirs.into_iter().rev() {
                    instructions.codex_rules(dir, "Project");
                }
                memory.codex_memory(&self.codex);
            }
            "claude" => {
                instructions.add(&self.claude.join("CLAUDE.md"), "User", "");
                instructions.markdown(&self.claude.join("rules"), "User");
                for dir in cwd.ancestors() {
                    let start = instructions.entries.len();
                    instructions.add(&dir.join("CLAUDE.md"), "Project", "");
                    instructions.add(&dir.join(".claude/CLAUDE.md"), "Project", "");
                    instructions.add(&dir.join("CLAUDE.local.md"), "Project", "");
                    if start == instructions.entries.len() {
                        instructions.add(
                            &dir.join("AGENTS.md"),
                            "Project",
                            "Fallback instructions",
                        );
                    }
                    instructions.markdown(&dir.join(".claude/rules"), "Project");
                }
                instructions.imports(self);
                memory.claude_memory(&self.claude, &self.project);
            }
            _ => {}
        }
        catalog.limited |= instructions.limited || memory.limited;
        catalog.instructions = instructions.entries;
        catalog.memory = memory.entries;
        catalog
    }

    fn import(&self, parent: &Path, token: &str) -> Option<PathBuf> {
        let file = token
            .strip_prefix('@')?
            .trim_end_matches([',', '.', ')', ';']);
        let path = if let Some(relative) = file.strip_prefix("~/") {
            self.home.join(relative)
        } else {
            parent.join(file)
        };
        if !local(&path) || path.extension()? != "md" {
            return None;
        }
        // A project file cannot turn an @import into arbitrary home-directory access.
        (path.starts_with(&self.project)
            || path == self.codex.join("AGENTS.md")
            || path == self.codex.join("AGENTS.override.md")
            || path.starts_with(self.claude.join("rules")))
        .then_some(path)
    }
}

/// Imports never follow an instruction's @references or walk above a registered root.
/// Each settings folder says whether it belongs to Claude Code or Codex.
pub(in crate::runtime) fn import_sources(
    folders: &[(bool, &Path)],
    project: Option<&Path>,
) -> (Vec<ContextEntry>, bool) {
    let mut files = Files::default();
    if let Some(path) = project {
        files.codex_rules(path, "Project");
        for name in ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"] {
            files.add(&path.join(name), "Project", "");
        }
        files.markdown(&path.join(".claude/rules"), "Rule");
    }
    for (is_claude, folder) in folders {
        // A large folder must not hide another account's files.
        files.checks = 0;
        match (is_claude, project) {
            (true, Some(path)) => files.claude_memory(folder, path),
            (true, None) => {
                files.add(&folder.join("CLAUDE.md"), "User", "");
                files.markdown(&folder.join("rules"), "Rule");
            }
            (false, Some(_)) => {}
            (false, None) => {
                files.codex_rules(folder, "User");
                files.codex_memory(folder);
            }
        }
    }
    (files.entries, files.limited)
}

#[derive(Default)]
struct Files {
    entries: Vec<ContextEntry>,
    checks: usize,
    limited: bool,
}

impl Files {
    fn codex_memory(&mut self, codex: &Path) {
        for folder in ["memories", "memories_v2"] {
            let dir = codex.join(folder);
            self.add(&dir.join("memory_summary.md"), "User summary", "");
            self.add(&dir.join("MEMORY.md"), "User index", "");
            self.markdown(&dir.join("extensions/ad_hoc/notes"), "User note");
        }
    }

    fn claude_memory(&mut self, claude: &Path, project: &Path) {
        let main = linked_main(project);
        let slug = main
            .as_deref()
            .unwrap_or(project)
            .to_string_lossy()
            .replace(|ch: char| !ch.is_ascii_alphanumeric(), "-");
        let dir = claude.join("projects").join(slug).join("memory");
        self.add(&dir.join("MEMORY.md"), "Project index", "");
        self.markdown(&dir, "Project");
    }

    fn check(&mut self) -> bool {
        self.checks += 1;
        self.limited |= self.checks > MAX_CHECKS;
        self.checks <= MAX_CHECKS
    }

    fn add(&mut self, path: &Path, source: &str, description: &str) {
        if !self.check() || !local(path) {
            return;
        }
        let Some(path) = resolved(path).filter(|p| p == path && p.is_file()) else {
            return;
        };
        let Some(text) = path.to_str() else { return };
        if self.entries.iter().any(|e| e.path.as_deref() == Some(text)) {
            return;
        }
        self.entries.push(ContextEntry {
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            description: description.into(),
            source: source.into(),
            path: Some(text.into()),
            resolved_path: None,
            id: Some(String::new()),
        });
    }

    fn codex_rules(&mut self, dir: &Path, source: &str) {
        for name in ["AGENTS.override.md", "AGENTS.md"] {
            if !self.check() {
                return;
            }
            let path = dir.join(name);
            if read_bytes(&path, PREVIEW_BYTES).is_some_and(|text| !text.trim_ascii().is_empty()) {
                self.add(&path, source, "");
                break;
            }
        }
    }

    fn markdown(&mut self, dir: &Path, source: &str) {
        let mut dirs = vec![dir.to_owned()];
        let start = self.entries.len();
        while let Some(dir) = dirs.pop() {
            if !self.check() {
                break;
            }
            if !local(&dir) || resolved(&dir).as_ref() != Some(&dir) {
                continue;
            }
            let Ok(files) = fs::read_dir(dir) else {
                continue;
            };
            for file in files.flatten() {
                if !self.check() {
                    break;
                }
                if file.file_name().to_string_lossy().starts_with('.') {
                    continue;
                }
                let path = file.path();
                if file.file_type().is_ok_and(|ty| ty.is_dir()) {
                    dirs.push(path);
                } else if path.extension().is_some_and(|ext| ext == "md") {
                    self.add(&path, source, "");
                }
            }
        }
        self.entries[start..].sort_by(|a, b| a.path.cmp(&b.path));
    }

    fn imports(&mut self, roots: &Roots) {
        let mut start = 0;
        for _ in 0..MAX_IMPORT_DEPTH {
            let end = self.entries.len();
            for index in start..end {
                let entry = &self.entries[index];
                let Ok(preview) = read(entry) else { continue };
                self.limited |= preview.truncated;
                let Some(parent) = entry.path.as_deref().and_then(|p| Path::new(p).parent()) else {
                    continue;
                };
                let parent = parent.to_owned();
                let description = format!("Imported by {}", entry.name);
                let mut fenced = false;
                for line in preview.text.lines() {
                    let line = line.trim_start();
                    if line.starts_with("```") || line.starts_with("~~~") {
                        fenced = !fenced;
                    } else if !fenced {
                        for token in line.split_whitespace() {
                            if let Some(path) = roots.import(&parent, token) {
                                self.add(&path, "Import", &description);
                                if self.checks > MAX_CHECKS {
                                    return;
                                }
                            }
                        }
                    }
                }
            }
            if end == self.entries.len() {
                return;
            }
            start = end;
        }
        self.limited = true;
    }
}
