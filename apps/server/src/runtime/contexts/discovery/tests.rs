use super::*;

struct Fixture {
    dir: PathBuf,
    roots: Roots,
}

impl Fixture {
    fn new() -> Self {
        let dir = env::temp_dir().join(format!("tuki-contexts-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let dir = resolved(&dir).unwrap();
        let home = dir.join("home");
        Self {
            roots: Roots {
                library_skills: Some(dir.join("library/skills")),
                accounts: vec![home.join(".claude"), home.join(".codex")],
                claude: home.join(".claude"),
                codex: home.join(".codex"),
                project: dir.join("checkout"),
                workspace_alias: None,
                home,
            },
            dir,
        }
    }

    fn put(&self, name: &str, text: &str) -> PathBuf {
        let path = self.dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        path
    }

    fn memory(&self, project: &str) -> String {
        let slug = self
            .dir
            .join(project)
            .to_string_lossy()
            .replace(|c: char| !c.is_ascii_alphanumeric(), "-");
        format!("home/.claude/projects/{slug}/memory")
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.dir).unwrap();
    }
}

fn texts(files: &[ContextEntry]) -> Vec<String> {
    files
        .iter()
        .map(|entry| read(entry).unwrap().text)
        .collect()
}

#[test]
fn registry_accounts_only_read_their_own_instructions() {
    let f = Fixture::new();
    f.put("checkout/.git/HEAD", "example");
    for (agent, file) in [("claude", "CLAUDE.md"), ("codex", "AGENTS.md")] {
        let id = format!("registry-{agent}-acp~12345678");
        let expected = f.put(&format!("extra/{file}"), "Work");
        let folders = [(id.clone(), f.dir.join("extra"))];
        let found = discover(&id, &f.roots.project, Some(&[]), &folders);
        // Project ancestors can also have instructions. Only inspect this fixture.
        let own = found
            .instructions
            .iter()
            .find(|entry| entry.path.as_deref().map(Path::new) == Some(expected.as_path()))
            .expect("the registry account's instructions");
        assert_eq!(read(own).unwrap().text, "Work");
        let removed = discover(&id, &f.roots.project, Some(&[]), &[]);
        assert!(removed.instructions.is_empty());
    }
}

#[test]
fn codex_prefers_nonempty_overrides_and_excludes_unrelated_memory() {
    let f = Fixture::new();
    f.put("home/.codex/AGENTS.md", "global");
    f.put("checkout/AGENTS.md", "shadowed");
    f.put("checkout/AGENTS.override.md", "override");
    f.put("checkout/sub/AGENTS.md", "cwd");
    f.put("checkout/sub/AGENTS.override.md", "\n  ");
    f.put("home/.codex/memories/memory_summary.md", "summary");
    f.put("home/.codex/memories/MEMORY.md", "index");
    f.put("home/.codex/memories/raw_memories.md", "private");
    f.put(
        "home/.codex/memories/rollout_summaries/transcript.md",
        "private",
    );
    f.put(
        "home/.codex/memories_v2/extensions/ad_hoc/notes/fact.md",
        "note",
    );
    let cwd = f.roots.project.join("sub");
    let catalog = f.roots.catalog("codex", &cwd, None);
    assert_eq!(texts(&catalog.instructions), ["global", "override", "cwd"]);
    assert_eq!(texts(&catalog.memory), ["summary", "index", "note"]);
    let other = f.roots.catalog("other", &cwd, None);
    assert!(other.instructions.is_empty() && other.memory.is_empty());
}

#[test]
fn claude_follows_safe_imports_once_and_scopes_the_memory_index() {
    let f = Fixture::new();
    f.put("home/.claude/CLAUDE.md", "@~/.codex/AGENTS.md");
    f.put("home/.codex/AGENTS.md", "shared");
    f.put("home/private.md", "private");
    f.put(
        "checkout/CLAUDE.md",
        "@AGENTS.md\n@~/private.md\n@../home/private.md\n~~~\n@sample.md\n~~~",
    );
    f.put("checkout/sample.md", "ignored");
    f.put("checkout/AGENTS.md", "@CLAUDE.md @docs/policy.md");
    f.put("checkout/docs/policy.md", "policy");
    f.put("checkout/sub/AGENTS.md", "fallback");
    f.put("checkout/.claude/rules/nested/check.md", "rule");
    f.put(&format!("{}/MEMORY.md", f.memory("other")), "private");
    let memory = f.memory("checkout");
    f.put(&format!("{memory}/MEMORY.md"), "index");
    f.put(&format!("{memory}/topic.md"), "topic");
    let catalog = f
        .roots
        .catalog("claude", &f.roots.project.join("sub"), None);
    let entries = texts(&catalog.instructions);
    for expected in [
        "shared",
        "policy",
        "fallback",
        "rule",
        "@CLAUDE.md @docs/policy.md",
    ] {
        assert_eq!(entries.iter().filter(|e| *e == expected).count(), 1);
    }
    assert!(!entries.iter().any(|e| e == "private" || e == "ignored"));
    assert_eq!(texts(&catalog.memory), ["index", "topic"]);
    assert_eq!(catalog.memory[0].source, "Project index");
    assert!(!catalog.limited);
}

#[test]
fn claude_shares_main_checkout_memory_only_with_a_verified_git_link() {
    let f = Fixture::new();
    let link = f.dir.join("main/.git/worktrees/branch");
    let marker = f.put("checkout/.git", &format!("gitdir: {}\n", link.display()));
    f.put("main/.git/worktrees/branch/gitdir", "wrong");
    f.put(&format!("{}/MEMORY.md", f.memory("main")), "shared");
    assert!(
        f.roots
            .catalog("claude", &f.roots.project, None)
            .memory
            .is_empty()
    );
    f.put(
        "main/.git/worktrees/branch/gitdir",
        marker.to_str().unwrap(),
    );
    assert_eq!(
        texts(&f.roots.catalog("claude", &f.roots.project, None).memory),
        ["shared"]
    );
}

#[test]
fn only_missing_lists_fall_back_to_provider_skill_folders() {
    let f = Fixture::new();
    let cwd = &f.roots.project.join("packages/app");
    f.put("checkout/.agents/skills/one/SKILL.md", "one");
    f.put("checkout/packages/.agents/skills/build/SKILL.md", "build");
    f.put("checkout/packages/app/.agents/skills/app/SKILL.md", "app");
    f.put(
        "checkout/packages/other/.agents/skills/other/SKILL.md",
        "sibling",
    );
    f.put("home/.agents/skills/two/SKILL.md", "two");
    f.put("home/.codex/skills/three/SKILL.md", "three");
    f.put("home/.codex/skills/.system/four/SKILL.md", "four");
    f.put("home/.claude/skills/five/SKILL.md", "five");
    f.put("checkout/.claude/skills/six/SKILL.md", "six");
    f.put("home/.claude/skills/.trash/deleted/SKILL.md", "hidden");
    f.put("checkout/.agents/skills/other/unrelated/SKILL.md", "nested");
    let codex = f.roots.catalog("codex", cwd, None);
    assert!(!codex.skills_reported);
    assert_eq!(
        texts(&codex.skills),
        ["app", "build", "four", "one", "three", "two"]
    );
    assert_eq!(codex.skills[0].source, "Project");
    assert_eq!(codex.skills[5].source, "User");
    let claude = f.roots.catalog("claude", cwd, None);
    assert_eq!(texts(&claude.skills), ["five", "six"]);
    assert!(f.roots.catalog("other", cwd, None).skills.is_empty());
    let empty = f.roots.catalog("codex", cwd, Some(&[]));
    assert!(empty.skills_reported && empty.skills.is_empty());
    let live = Skill {
        name: "live".into(),
        description: "Advertised".into(),
        path: None,
    };
    let listed = f.roots.catalog("claude", cwd, Some(&[live]));
    assert!(listed.skills_reported);
    assert_eq!(listed.skills.len(), 1);
    assert_eq!(listed.skills[0].name, "live");
}

#[test]
fn only_approved_skills_preview_and_large_utf8_stays_valid() {
    let f = Fixture::new();
    let prefix = "x".repeat(PREVIEW_BYTES - 1);
    let path = f.put(
        "checkout/.agents/skills/review/SKILL.md",
        &format!("{prefix}🌿"),
    );
    let allowed = f.roots.skill("review", "Review a change", path.to_str());
    assert_eq!(allowed.source, "Project");
    let preview = read(&allowed).unwrap();
    assert!(preview.truncated);
    assert_eq!(preview.text, prefix);
    fs::write(&path, "binary\0").unwrap();
    assert!(read(&allowed).is_err());
    let other = f.put("other/SKILL.md", "private");
    let disguised = f.put("checkout/secret.md", "private");
    for path in [other, disguised, PathBuf::from("SKILL.md"), PathBuf::new()] {
        let entry = f.roots.skill("review", "Review a change", path.to_str());
        assert!(entry.id.is_none());
        assert!(read(&entry).is_err());
        assert_eq!(entry.description, "Review a change");
    }
}

#[test]
fn capped_scans_keep_a_useful_partial_list() {
    let f = Fixture::new();
    for index in 0..10 {
        f.put(&format!("checkout/{index}.md"), "note");
    }
    let mut files = Files {
        checks: MAX_CHECKS - 5,
        ..Files::default()
    };
    files.markdown(&f.roots.project, "Project");
    assert!(files.limited);
    assert!((1..10).contains(&files.entries.len()));
    assert_eq!(read(&files.entries[0]).unwrap().text, "note");
}

// The cross-platform WebSocket fixture uses a junction on Windows.
#[cfg(unix)]
#[test]
fn skill_links_resolve_to_shared_sources_and_reject_retargeting() {
    use std::os::unix::fs::symlink;
    let f = Fixture::new();
    let shared = f.put("home/.agents/skills/review/SKILL.md", "shared");
    let link = f.roots.claude.join("skills/review");
    fs::create_dir_all(link.parent().unwrap()).unwrap();
    symlink(shared.parent().unwrap(), &link).unwrap();
    let advertised = link.join("SKILL.md");
    let entry = f.roots.skill("review", "", advertised.to_str());
    assert_eq!(entry.source, "User");
    assert_eq!(
        entry.resolved_path,
        Some(resolved(&shared).unwrap().display().to_string())
    );
    assert_eq!(read(&entry).unwrap().text, "shared");
    let alias = f.roots.claude.join("skills/second");
    symlink(shared.parent().unwrap(), &alias).unwrap();
    assert_eq!(
        texts(&f.roots.catalog("claude", &f.roots.project, None).skills),
        ["shared"]
    );
    fs::remove_file(alias).unwrap();
    fs::remove_file(&link).unwrap();
    let outside = f.put("other/SKILL.md", "private");
    symlink(outside.parent().unwrap(), &link).unwrap();
    assert!(read(&entry).is_err());
    assert!(
        f.roots
            .skill("review", "", advertised.to_str())
            .id
            .is_none()
    );
    assert!(
        f.roots
            .catalog("claude", &f.roots.project, None)
            .skills
            .is_empty()
    );
}
