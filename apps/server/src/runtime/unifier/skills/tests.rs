use super::*;

struct Fixture {
    root: PathBuf,
    roots: [PathBuf; 2],
}

impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("tuki-skills-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        let root = dunce::canonicalize(path).unwrap();
        let roots = [root.join(".agents/skills"), root.join(".claude/skills")];
        for dir in &roots {
            fs::create_dir_all(dir).unwrap();
        }
        Self { root, roots }
    }

    fn put(&self, folder: &str) -> PathBuf {
        let path = self.root.join(folder);
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("SKILL.md"), "A portable skill").unwrap();
        path
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

#[test]
#[cfg(unix)]
fn relative_aliases_are_recognized_but_not_owned() -> Result<()> {
    let f = Fixture::new();
    let skill = f.put(".agents/skills/review");
    let alias = f.roots[1].join("review");
    std::os::unix::fs::symlink("../../.agents/skills/review", &alias)?;
    let mut warnings = Vec::new();
    assert_eq!(scan(&f.roots, &mut warnings).len(), 1);
    assert!(warnings.is_empty());
    assert_eq!(existing_target(&alias)?, skill);
    assert!(!linked(&alias, &skill));
    assert!(unlink(&alias, &skill).is_err());
    assert_eq!(fs::canonicalize(alias)?, skill);
    Ok(())
}

#[test]
fn aliases_share_one_bundle_and_script_changes_invalidate_its_hash() -> Result<()> {
    let f = Fixture::new();
    let skill = f.put(".agents/skills/review");
    let other = f.put(".claude/skills/build");
    f.put(".agents/skills/synced");
    f.put(".agents/skills/.system");
    f.put(".agents/skills/.hidden");
    fs::create_dir(f.roots[0].join(".git"))?;
    let alias = f.roots[1].join("review");
    link(&skill, &alias)?;
    let script = skill.join("check.sh");
    fs::write(&script, "exit 0")?;
    let mut warnings = Vec::new();
    let initial = scan(&f.roots, &mut warnings);
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(initial.len(), 2);
    assert_eq!(initial[0].path, other);
    assert_eq!(initial[1].path, skill);
    assert_eq!(initial[1].name, "review");
    fs::write(&script, "exit 1")?;
    let updated = scan(&f.roots, &mut warnings);
    assert_eq!(initial[0].hash, updated[0].hash);
    assert_ne!(initial[1].hash, updated[1].hash);
    assert_eq!(fs::read_to_string(alias.join("check.sh"))?, "exit 1");
    Ok(())
}

#[test]
fn skip_foreign_or_nested_links_private_files_and_unsafe_metadata() -> Result<()> {
    let f = Fixture::new();
    let outside = f.put("outside");
    link(&outside, &f.roots[0].join("alias"))?;
    let nested = f.put(".agents/skills/nested");
    link(&outside, &nested.join("scripts"))?;
    let hard = f.put(".agents/skills/hard");
    fs::hard_link(outside.join("SKILL.md"), hard.join("docs.md"))?;
    let secret = f.put(".agents/skills/secret");
    fs::write(secret.join(".env.local"), "private text")?;
    let large = f.put(".agents/skills/oversized");
    fs::File::create(large.join("asset"))?.set_len(16 * 1024 * 1024 + 1)?;
    let invalid = f.put(".agents/skills/invalid");
    fs::write(invalid.join("SKILL.md"), [0xff])?;
    let credential = f.put(".agents/skills/credential");
    fs::write(
        credential.join("notes.md"),
        format!("tuki_secret_{}", uuid::Uuid::new_v4()),
    )?;
    let included = f.put(".claude/skills/valid");
    let mut warnings = Vec::new();
    let skills = scan(&f.roots, &mut warnings);
    assert_eq!(skills.len(), 1);
    assert_eq!(skills[0].path, included);
    assert!(!warnings.is_empty());
    assert!(warnings.iter().all(|line| !line.contains("private text")));
    Ok(())
}

#[test]
fn reject_a_linked_root_and_a_replaced_parent() -> Result<()> {
    let f = Fixture::new();
    let skill = f.put(".agents/skills/review");
    let parent = f.root.join("alias");
    link(&f.roots[1], &parent)?;
    let through_alias = parent.join("review");
    assert!(link(&skill, &through_alias).is_err());
    let real = f.roots[1].join("review");
    link(&skill, &real)?;
    assert!(unlink(&through_alias, &skill).is_err());
    assert!(linked(&real, &skill));
    let mut warnings = Vec::new();
    assert!(scan(&[parent], &mut warnings).is_empty());
    assert!(!warnings.is_empty());
    Ok(())
}

#[test]
fn stop_before_hashing_an_incomplete_bundle() -> Result<()> {
    let f = Fixture::new();
    let skill = f.put(".agents/skills/review");
    fs::write(skill.join("instructions.md"), "read me")?;
    assert!(bundle(&skill, &mut 1, &mut 1000).is_err());
    assert!(bundle(&skill, &mut 2, &mut 2).is_err());
    assert!(bundle(&skill, &mut 2, &mut 1000).is_ok());
    Ok(())
}

#[test]
fn independent_skills_with_matching_names_are_a_conflict() {
    let f = Fixture::new();
    f.put(".agents/skills/review");
    f.put(".claude/skills/review");
    let mut warnings = Vec::new();
    let skills = scan(&f.roots, &mut warnings);
    assert_eq!(skills.len(), 2);
    assert_ne!(skills[0].path, skills[1].path);
    assert!(warnings.iter().any(|line| line.contains("same name")));
}

#[test]
fn never_replace_a_user_folder_or_remove_a_retargeted_link() -> Result<()> {
    let f = Fixture::new();
    let original = f.put(".agents/skills/review");
    let replacement = f.put(".agents/skills/other");
    let target = f.roots[1].join("review");
    link(&original, &target)?;
    assert!(linked(&target, &original));
    assert!(link(&replacement, &target).is_err());
    unlink(&target, &original)?;
    assert!(fs::symlink_metadata(&target).is_err());
    assert!(original.join("SKILL.md").is_file());
    link(&replacement, &target)?;
    assert!(unlink(&target, &original).is_err());
    assert!(linked(&target, &replacement));
    // The literal destination of a broken link still proves which link we own.
    fs::rename(&replacement, f.root.join("moved"))?;
    assert!(link(&original, &target).is_err());
    unlink(&target, &replacement)?;
    f.put(".claude/skills/review");
    assert!(link(&original, &target).is_err());
    assert!(unlink(&target, &original).is_err());
    assert!(target.join("SKILL.md").is_file());
    Ok(())
}
