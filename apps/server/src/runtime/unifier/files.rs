//! Stage every change first and check ownership again at publication. Never
//! follow a replaced parent, remove a directory tree, or restore over an edit.
use super::{
    Result,
    project_context::{regular, replace},
    skills,
};
use std::{
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};
pub(super) const LIMIT: usize = 2 * 1024 * 1024;

pub(super) fn directory(dir: &Path, create: bool) -> Result<()> {
    if !super::discovery::local(dir) {
        return Err("Use an absolute local directory.".into());
    }
    match fs::symlink_metadata(dir) {
        Ok(meta) if meta.is_dir() && dunce::canonicalize(dir)? == dir => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => {
            directory(dir.parent().ok_or("Missing directory.")?, create)?;
            if create {
                let options = fs::DirBuilder::new();
                #[cfg(unix)]
                let options = {
                    use std::os::unix::fs::DirBuilderExt as _;
                    let mut options = options;
                    options.mode(0o700);
                    options
                };
                options.create(dir)?;
            }
            Ok(())
        }
        _ => Err("Resolve linked or inaccessible context directories first.".into()),
    }
}

fn parent(path: &Path, create: bool) -> Result<()> {
    directory(path.parent().ok_or("Missing context parent.")?, create)
}

pub(super) fn text(path: &Path) -> Result<Option<String>> {
    parent(path, false)?;
    let Some(file) = regular(path)? else {
        return Ok(None);
    };
    let mut body = String::new();
    file.take((LIMIT + 1) as u64).read_to_string(&mut body)?;
    if body.len() > LIMIT || body.contains('\0') {
        return Err("Use UTF-8 context files up to 2 MiB.".into());
    }
    Ok(Some(body))
}

#[derive(PartialEq)]
enum Entry {
    File(String),
    Link(PathBuf),
    Missing,
}

struct Change {
    path: PathBuf,
    before: Entry,
    after: Entry,
}

impl Change {
    fn publish(&self, undo: bool) -> Result<()> {
        let (before, after) = if undo {
            (&self.after, &self.before)
        } else {
            (&self.before, &self.after)
        };
        let path = &self.path;
        parent(path, true)?;
        let valid = match before {
            Entry::File(old) => text(path)?.as_ref() == Some(old),
            Entry::Link(target) => skills::linked(path, target),
            Entry::Missing => {
                fs::symlink_metadata(path).is_err_and(|e| e.kind() == ErrorKind::NotFound)
            }
        };
        if !valid {
            return Err(super::STALE.into());
        }
        match after {
            Entry::File(body) => replace(path, body),
            Entry::Link(target) => skills::link(target, path),
            Entry::Missing => match before {
                Entry::Link(target) => skills::unlink(path, target),
                Entry::File(_) => Ok(fs::remove_file(path)?),
                Entry::Missing => unreachable!(),
            },
        }
    }
}

#[derive(Default)]
pub(super) struct Changes(Vec<Change>);
impl Changes {
    pub fn write(&mut self, path: PathBuf, before: Option<String>, after: Option<String>) {
        if before != after {
            self.0.push(Change {
                path,
                before: before.map_or(Entry::Missing, Entry::File),
                after: after.map_or(Entry::Missing, Entry::File),
            });
        }
    }
    pub fn attach(&mut self, path: PathBuf, target: PathBuf) {
        self.0.push(Change {
            path,
            before: Entry::Missing,
            after: Entry::Link(target),
        });
    }
    pub fn detach(&mut self, path: PathBuf, target: PathBuf) {
        self.0.push(Change {
            path,
            before: Entry::Link(target),
            after: Entry::Missing,
        });
    }
    pub fn commit(self) -> Result<()> {
        if self
            .0
            .iter()
            .any(|c| matches!(&c.after,Entry::File(s) if s.len()>LIMIT))
        {
            return Err("A generated file would exceed 2 MiB. Shorten the instructions or share fewer items.".into());
        }
        for (i, change) in self.0.iter().enumerate() {
            if let Err(error) = change.publish(false) {
                let mut failed = false;
                for earlier in self.0[..i].iter().rev() {
                    failed |= earlier.publish(true).is_err();
                }
                if failed {
                    return Err("A file changed during recovery. Review the context folders before retrying.".into());
                }
                return Err(error);
            }
        }
        Ok(())
    }
}

#[test]
fn later_conflict_restores_previously_published_files_and_links() {
    let path = std::env::temp_dir().join(format!("tuki-restore-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&path).unwrap();
    let root = dunce::canonicalize(path).unwrap();
    let file = root.join("AGENTS.md");
    let link = root.join("alias");
    let source = root.join("source");
    fs::create_dir(&source).unwrap();
    let last = root.join("CLAUDE.md");
    fs::write(&file, "original").unwrap();
    let mut changes = Changes::default();
    changes.write(
        file.clone(),
        Some("original".into()),
        Some("updated".into()),
    );
    changes.attach(link.clone(), source.clone());
    changes.write(last.clone(), None, Some("pending".into()));
    fs::write(&last, "concurrent edit").unwrap();
    assert!(changes.commit().is_err());
    assert_eq!(text(&last).unwrap().as_deref(), Some("concurrent edit"));
    assert_eq!(text(&file).unwrap().as_deref(), Some("original"));
    assert!(!link.exists() && source.is_dir());
    fs::remove_dir_all(root).unwrap();
}
