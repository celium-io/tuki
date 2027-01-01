use crate::runtime::{Data, Hub, Result, Thread, Viewer, github, uuid};
use tuki_protocol::{GithubKind, SearchScope, SearchSource, ThreadSearchHit, ThreadSearchPage};

const LIMIT: usize = 40;

impl Thread {
    pub(in crate::runtime) fn searchable_in(&self, root: &str) -> bool {
        self.composer.is_none()
            && self.meta.workspace == root
            && self.meta.fields["archived"] != true
            && self.meta.fields["sideChat"] != true
    }
}

// Map the folded offset back to the original text. Lowercasing can expand a character.
fn excerpt(text: &str, needle: &str) -> Option<String> {
    let offset = text.to_lowercase().find(needle)?;
    let mut folded = 0;
    let mut start = 0;
    let mut end = text.len();
    for (index, ch) in text.char_indices() {
        if folded <= offset {
            start = index;
        }
        if folded >= offset + needle.len() {
            end = index;
            break;
        }
        folded += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
    }
    let left = text[..start]
        .char_indices()
        .rev()
        .nth(35)
        .map_or(0, |(i, _)| i);
    let right = text[end..]
        .char_indices()
        .nth(64)
        .map_or(text.len(), |(i, _)| end + i);
    // The client verifies this exact substring after navigation, including literal ellipses.
    Some(text[left..right].to_owned())
}

// Keep a single continuation per viewer. Freeze the thread order, not the text
// or the permissions. An old connection cannot continue another viewer's search.
pub(in crate::runtime) struct Search {
    token: String,
    origin: String,
    root: String,
    project: Option<String>,
    scope: Option<SearchScope>,
    needle: String,
    remaining: Vec<Candidate>,
}

struct Candidate {
    id: String,
    instance: u64,
    before: Option<usize>,
}

fn project<'a>(data: &'a Data, root: &str) -> Option<&'a str> {
    data.folder(root).and_then(|folder| folder.id.as_deref())
}

impl Search {
    fn includes(&self, data: &Data, t: &Thread) -> bool {
        let Some(scope) = self.scope else {
            return t.searchable_in(&self.root);
        };
        t.composer.is_none()
            && (t.meta.fields["archived"] == true) == (scope == SearchScope::Archived)
            && (scope != SearchScope::Project
                || t.meta.workspace == self.root
                || (self.project.is_some()
                    && project(data, &t.meta.workspace) == self.project.as_deref()))
    }

    fn metadata(&self, data: &Data, t: &Thread, workspace: bool) -> Option<ThreadSearchHit> {
        let hit = |source, text: &str| {
            excerpt(text, &self.needle).map(|excerpt| ThreadSearchHit {
                thread_id: t.id(),
                source,
                excerpt,
            })
        };
        if let Some(title) = t.meta.fields["title"].as_str()
            && let Some(found) = hit(SearchSource::Title, title)
        {
            return Some(found);
        }
        if !workspace {
            return None;
        }
        if let Some(branch) = data
            .worktree_branches
            .get(&t.meta.workspace)
            .or_else(|| data.primary_branches.get(&t.meta.workspace))
            && let Some(found) = hit(SearchSource::Branch, branch)
        {
            return Some(found);
        }
        github::links(t)
            .ok()?
            .into_iter()
            .filter(|link| link.kind == GithubKind::Pull)
            .find_map(|link| {
                hit(
                    SearchSource::PullRequest,
                    &format!("{}#{} {}", link.repo, link.id, link.title),
                )
            })
    }

    fn check_origin(&self, data: &Data) -> Result<()> {
        if data
            .threads
            .get(&self.origin)
            .is_none_or(|t| t.meta.workspace != self.root)
            || project(data, &self.root) != self.project.as_deref()
        {
            return Err("Working folder changed.".into());
        }
        Ok(())
    }
}

impl Hub {
    pub(in crate::runtime) async fn search_threads(
        &self,
        viewer: &mut Viewer,
        root: String,
        query: String,
        scope: Option<SearchScope>,
        cursor: Option<String>,
    ) -> Result<ThreadSearchPage> {
        let query = query.trim();
        if query.is_empty() || query.chars().count() > 200 {
            return Err("Enter search text of 1 to 200 characters.".into());
        }
        let needle = query.to_lowercase();
        let mut search = if let Some(token) = cursor {
            let valid = viewer.search.as_ref().is_some_and(|s| {
                s.token == token
                    && s.origin == viewer.selected
                    && s.root == root
                    && s.scope == scope
                    && s.needle == needle
            });
            if !valid {
                return Err("Search changed. Search again.".into());
            }
            viewer.search.take().unwrap()
        } else {
            viewer.search = None;
            let data = self.data.lock().await;
            let mut search = Search {
                token: String::new(),
                origin: viewer.selected.clone(),
                project: project(&data, &root).map(str::to_owned),
                root,
                scope,
                needle,
                remaining: Vec::new(),
            };
            search.check_origin(&data)?;
            let mut order = data
                .threads
                .values()
                .filter(|t| search.includes(&data, t))
                .map(|t| {
                    (
                        t.meta.fields["updated"].as_u64(),
                        std::cmp::Reverse(t.id()),
                        t.instance,
                    )
                })
                .collect::<Vec<_>>();
            drop(data);
            order.sort_unstable();
            search.remaining = order
                .into_iter()
                .map(|(_, std::cmp::Reverse(id), instance)| Candidate {
                    id,
                    instance,
                    before: None,
                })
                .collect();
            search
        };
        let workspace = viewer.role.phone().is_none_or(|grant| grant.workspace());
        let mut page = ThreadSearchPage::default();
        let mut bytes = 0;
        // Look ahead one hit so exactly 40 matches don't offer an empty page.
        let mut push = |hit: ThreadSearchHit| -> Result<bool> {
            if scope.is_some() {
                bytes += serde_json::to_vec(&hit)?.len() + 1;
            }
            if page.hits.len() == LIMIT || (!page.hits.is_empty() && bytes > 18_000) {
                return Ok(false);
            }
            page.hits.push(hit);
            Ok(true)
        };
        'scan: while let Some(mut candidate) = search.remaining.pop() {
            // Release the shared lock between batches even for a single long thread.
            let data = self.data.lock().await;
            viewer.check_connected()?;
            search.check_origin(&data)?;
            let Some(t) = data
                .threads
                .get(&candidate.id)
                .filter(|t| t.instance == candidate.instance && search.includes(&data, t))
            else {
                continue;
            };
            if scope.is_some()
                && candidate.before.is_none()
                && let Some(hit) = search.metadata(&data, t, workspace)
                && !push(hit)?
            {
                search.remaining.push(candidate);
                break;
            }
            let end = candidate
                .before
                .unwrap_or(t.entries.len())
                .min(t.entries.len());
            let start = end.saturating_sub(256);
            for i in (start..end).rev() {
                let entry = &t.entries[i];
                if let Some((_, text)) = entry.visible_message()
                    && let Some(excerpt) = excerpt(text, &search.needle)
                    && !push(ThreadSearchHit {
                        thread_id: candidate.id.clone(),
                        source: SearchSource::Message {
                            position: entry.position,
                        },
                        excerpt,
                    })?
                {
                    candidate.before = Some(i + 1);
                    search.remaining.push(candidate);
                    break 'scan;
                }
            }
            if start > 0 {
                candidate.before = Some(start);
                search.remaining.push(candidate);
            }
        }
        viewer.check_connected()?;
        if scope.is_some() && !search.remaining.is_empty() {
            search.token = uuid();
            page.next = Some(search.token.clone());
            viewer.search = Some(search);
        }
        Ok(page)
    }
}
