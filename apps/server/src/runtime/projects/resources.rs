//! Only explicit references are shared. Never mine messages or fetch agent-supplied URLs.
use super::{Data, Hub, Result, Value, agent_tools::Caller, json, uuid};
use crate::{runtime::github, storage::Operation};
use serde::Deserialize;
use std::collections::BTreeMap;
use tuki_protocol::{
    GithubKind, ProjectResource as Resource, ResourceCategory as Category, ResourceSource as Source,
};

const STALE: &str = "Project resources changed. List them again.";
const INVALID: &str =
    "Choose a project file, folder or ordinary web link without credentials or query parameters.";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::runtime) enum Action {
    List {
        search: Option<String>,
        offset: Option<usize>,
    },
    Save {
        category: Category,
        target: String,
        title: String,
        description: String,
        revision: Option<String>,
    },
    Retire {
        revision: String,
    },
}

fn key(item: &Resource) -> String {
    if let Some(root) = &item.root {
        return format!("{root}\0{}", item.target);
    }
    item.target.clone()
}

fn github_url(repo: &str, kind: GithubKind, id: &str) -> String {
    let section = if kind == GithubKind::Pull {
        "pull"
    } else {
        "issues"
    };
    format!(
        "https://github.com/{}/{section}/{id}",
        repo.to_ascii_lowercase()
    )
}

fn web_target(input: &str, category: &mut Category) -> Result<String> {
    if input
        .split_once("://")
        .is_none_or(|(_, rest)| rest.starts_with('/'))
        || input.chars().any(char::is_control)
    {
        return Err(INVALID.into());
    }
    let url = reqwest::Url::parse(input).map_err(|_| INVALID)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || input.contains(['\\', '\0'])
        || input.chars().any(char::is_whitespace)
        || url.fragment().is_some_and(|s| s.contains(['=', '?']))
    {
        return Err(INVALID.into());
    }
    if url.host_str() == Some("github.com") && url.port().is_none() {
        let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
        if let [owner, repo, section @ ("issues" | "pull"), id] = parts.as_slice()
            && id.parse::<u64>().is_ok_and(|n| n > 0)
            && !id.starts_with('0')
            && !owner.is_empty()
            && !repo.is_empty()
        {
            *category = if *section == "pull" {
                Category::Pull
            } else {
                Category::Issue
            };
            return Ok(
                format!("https://github.com/{owner}/{repo}/{section}/{id}").to_ascii_lowercase()
            );
        }
    }
    if matches!(category, Category::Pull | Category::Issue) {
        return Err("Use a GitHub issue or pull request URL.".into());
    }
    Ok(url.to_string())
}

async fn reference(
    root: &str,
    mut category: Category,
    target: String,
    title: String,
    description: String,
) -> Result<Resource> {
    let title = title.trim().to_owned();
    if title.is_empty()
        || title
            .chars()
            .chain(description.chars())
            .any(char::is_control)
    {
        return Err("Use a short, single-line title and description.".into());
    }
    let (root, target) = if matches!(category, Category::File | Category::Folder) {
        if target.chars().any(char::is_control)
            || target.contains('\\')
            || target
                .split('/')
                .any(|s| s.is_empty() || s.starts_with('.'))
        {
            return Err(INVALID.into());
        }
        let file = crate::uploads::project_path(root.as_ref(), &target)
            .await
            .map_err(|_| INVALID)?;
        let meta = tokio::fs::metadata(&file).await.map_err(|_| INVALID)?;
        if !(category == Category::File && meta.is_file()
            || category == Category::Folder && meta.is_dir())
        {
            return Err(INVALID.into());
        }
        (Some(root.to_owned()), target)
    } else {
        (None, web_target(&target, &mut category)?)
    };
    Ok(Resource {
        category,
        target,
        root,
        title,
        description,
        revision: uuid(),
        source: Source::Agent,
        status: None,
    })
}

type Records = BTreeMap<String, Option<Resource>>;

fn by_revision<'a>(records: &'a Records, revision: &str) -> Result<&'a Resource> {
    records
        .values()
        .flatten()
        .find(|item| item.revision == revision)
        .ok_or_else(|| STALE.into())
}

impl Data {
    fn resource_scope(&self, caller: &Caller) -> Result<(String, String)> {
        caller.live_thread(self)?;
        let root = self.project_owner(&caller.id)?;
        let id = self
            .folder(root)
            .and_then(|f| f.id.clone())
            .ok_or("Open a named project first.")?;
        Ok((id, root.to_owned()))
    }
}

impl Hub {
    // Keep disk reads and sorting out of the shared session lock. A concurrent edit
    // invalidates the whole result, including an agent's authority to change it.
    async fn resources(
        &self,
        project: &str,
    ) -> Result<(tokio::sync::MutexGuard<'_, Data>, Records)> {
        let (revision, mut links) =
            {
                let d = self.data.lock().await;
                d.project_by_id(project).ok_or(STALE)?;
                let roots: std::collections::HashSet<_> = d
                    .folders
                    .iter()
                    .filter(|f| f.id.as_deref() == Some(project))
                    .map(|f| &f.root)
                    .collect();
                let mut links = Vec::new();
                for thread in d.threads.values().filter(|t| {
                    t.meta.fields["sideChat"] != true && roots.contains(&t.meta.workspace)
                }) {
                    for link in github::links(thread)? {
                        let active = d
                            .repository_root(&thread.meta.id, link.tracked_id.as_deref())
                            .is_ok();
                        links.push((active, link));
                    }
                }
                (d.resource_revision.clone(), links)
            };
        let records: Vec<(String, Option<Resource>)> = serde_json::from_value(
            self.store
                .run(Operation::ProjectResources {
                    project: project.into(),
                })
                .await?,
        )?;
        let mut rows: Records = records.into_iter().collect();
        // Apply live watches last. A dismissed target masks every matching thread.
        links.sort_by(|(live_a, a), (live_b, b)| {
            (live_a, a.watching, &a.revision).cmp(&(live_b, b.watching, &b.revision))
        });
        for (_, link) in links {
            let target = github_url(&link.repo, link.kind, &link.id);
            let item = Resource {
                revision: link.revision,
                category: if link.kind == GithubKind::Pull {
                    Category::Pull
                } else {
                    Category::Issue
                },
                target: target.clone(),
                title: link.title,
                description: String::new(),
                source: Source::Thread,
                status: Some(link.status),
                root: None,
            };
            match rows.get_mut(&target) {
                None => {
                    rows.insert(target, Some(item));
                }
                Some(None) => (),
                Some(Some(saved)) if saved.source == Source::Thread => {
                    *saved = item;
                }
                Some(Some(saved)) => {
                    saved.status = item.status;
                }
            }
        }
        let d = self.data.lock().await;
        if d.resource_revision != revision || d.project_by_id(project).is_none() {
            return Err(STALE.into());
        }
        Ok((d, rows))
    }

    async fn save_resource(
        &self,
        d: &mut Data,
        project: &str,
        target: String,
        item: Option<Resource>,
        previous: Option<String>,
    ) -> Result<()> {
        let main = &d.project_by_id(project).ok_or(STALE)?.root;
        let root = item
            .as_ref()
            .and_then(|r| r.root.as_ref())
            .unwrap_or(main)
            .clone();
        self.store
            .run(Operation::SaveProjectResource {
                project: project.to_owned(),
                root,
                key: target,
                data: item,
                previous,
            })
            .await?;
        d.resource_revision = uuid();
        self.notify();
        Ok(())
    }

    pub(in crate::runtime) async fn view_resources(
        &self,
        project: &str,
        offset: usize,
        dismiss: Option<String>,
    ) -> Result<Value> {
        let (mut d, rows) = self.resources(project).await?;
        if let Some(revision) = dismiss {
            let item = by_revision(&rows, &revision)?;
            self.save_resource(&mut d, project, key(item), None, None)
                .await?;
            return Ok(Value::Null);
        }
        drop(d);
        Ok(serde_json::to_value(
            rows.into_values()
                .flatten()
                .skip(offset)
                .take(100)
                .collect::<Vec<_>>(),
        )?)
    }

    pub(in crate::runtime) async fn resource_tool(
        &self,
        caller: &Caller,
        action: Action,
    ) -> Result<Value> {
        let (project, root) = self.data.lock().await.resource_scope(caller)?;
        let edit = match &action {
            Action::Save {
                category,
                target,
                title,
                description,
                revision,
            } => {
                caller.check_write(&*self.data.lock().await)?;
                Some((
                    reference(
                        &root,
                        *category,
                        target.clone(),
                        title.clone(),
                        description.clone(),
                    )
                    .await?,
                    revision.clone(),
                ))
            }
            _ => None,
        };
        let (mut d, mut rows) = self.resources(&project).await?;
        if d.resource_scope(caller)? != (project.clone(), root.clone()) {
            return Err(STALE.into());
        }
        rows.retain(|_, v| {
            v.as_ref()
                .is_none_or(|item| item.root.as_ref().is_none_or(|r| r == &root))
        });
        if let Some((item, revision)) = edit {
            caller.check_write(&d)?;
            let old = revision
                .map(|rev| by_revision(&rows, &rev).map(key))
                .transpose()?;
            let target = key(&item);
            if rows.contains_key(&target) && old.as_ref() != Some(&target) {
                return Err(STALE.into());
            }
            self.save_resource(&mut d, &project, target, Some(item.clone()), old)
                .await?;
            return Ok(json!(item));
        }
        match action {
            Action::List { search, offset } => {
                drop(d);
                let query = search.unwrap_or_default().to_lowercase();
                let mut found = rows
                    .into_values()
                    .flatten()
                    .filter(|r| {
                        [&r.title, &r.description, &r.target]
                            .iter()
                            .any(|s| s.to_lowercase().contains(&query))
                    })
                    .skip(offset.unwrap_or(0));
                let items: Vec<_> = found.by_ref().take(20).collect();
                Ok(json!({"items":items,"more":found.next().is_some()}))
            }
            Action::Retire { revision } => {
                caller.check_write(&d)?;
                let item = by_revision(&rows, &revision)?;
                self.save_resource(&mut d, &project, key(item), None, None)
                    .await?;
                Ok(json!({"retired":true}))
            }
            Action::Save { .. } => unreachable!(),
        }
    }

    pub(in crate::runtime) async fn remember_creation(
        &self,
        d: &mut Data,
        id: &str,
        repo: &str,
        kind: GithubKind,
        number: u64,
        title: String,
    ) -> Result<()> {
        let project = d
            .folder(d.project_owner(id)?)
            .and_then(|f| f.id.clone())
            .ok_or(STALE)?;
        let target = github_url(repo, kind, &number.to_string());
        let item = Resource {
            revision: uuid(),
            category: if kind == GithubKind::Pull {
                Category::Pull
            } else {
                Category::Issue
            },
            target: target.clone(),
            title,
            description: String::new(),
            source: Source::Created,
            status: Some("open".into()),
            root: None,
        };
        self.save_resource(d, &project, target, Some(item), None)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_references_match_the_thread_target_and_kind() {
        for (section, kind, expected) in [
            ("issues", GithubKind::Issue, Category::Issue),
            ("pull", GithubKind::Pull, Category::Pull),
        ] {
            let mut category = Category::Website;
            let input = format!("http://GitHub.com/Example/Project/{section}/12/#discussion");
            assert_eq!(
                web_target(&input, &mut category).unwrap(),
                github_url("example/project", kind, "12")
            );
            assert_eq!(category, expected);
        }
    }

    #[test]
    fn reject_ambiguous_or_private_web_references() {
        for scheme in ["http", "https"] {
            for rest in [
                "/example.org",
                "user@example.org",
                "example.org/?q=a",
                "example.org/#key=value",
                "example.org/a b",
            ] {
                let input = format!("{scheme}://{rest}");
                assert!(web_target(&input, &mut Category::Website).is_err());
            }
        }
        assert!(web_target("https://example.org/issues/7", &mut Category::Issue).is_err());
    }
}
