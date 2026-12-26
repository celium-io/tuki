use super::{CHANGED, HashMap, Result, Value, cli, json, read, string};
use sha2::{Digest, Sha256};
use tuki_protocol::{GithubResolution, GithubReviewComment, GithubReviewThread};

// REST's top-level comment is not a GraphQL thread. Join by the immutable
// comment node ID, never by file and line (which multiple discussions share).
async fn states(repo: &str, id: &str, head: &str) -> Result<HashMap<String, Value>> {
    let (owner, name) = repo.split_once('/').ok_or(CHANGED)?;
    let number = read::number(id)?;
    let result = cli::graphql(json!({
        "query": "query DiscussionStates($owner:String!, $name:String!, $number:Int!) {
            repository(owner:$owner,name:$name) {
                nameWithOwner
                pullRequest(number:$number) {
                    number headRefOid
                    reviewThreads(first:100) { nodes {
                        id path line isOutdated isResolved viewerCanResolve
                        comments(first:1) { totalCount nodes { id } }
                    } }
                }
            }
        }",
        "variables": {"owner":owner, "name":name, "number":number}
    }))
    .await?;
    let source = &result["data"]["repository"];
    let pull = &source["pullRequest"];
    if !result["errors"].is_null()
        || !string(&source["nameWithOwner"])?.eq_ignore_ascii_case(repo)
        || pull["number"] != number
        || pull["headRefOid"] != head
    {
        return Err(CHANGED.into());
    }
    let mut map = HashMap::new();
    for node in pull["reviewThreads"]["nodes"].as_array().ok_or(CHANGED)? {
        let root = string(&node["comments"]["nodes"][0]["id"])?;
        if root.is_empty() || map.insert(root, node.clone()).is_some() {
            return Err(CHANGED.into());
        }
    }
    Ok(map)
}

fn eligible(state: &Value, path: &str, line: u32, count: usize) -> bool {
    state["isResolved"] == false
        && state["viewerCanResolve"] == true
        && state["isOutdated"] == false
        && state["path"] == path
        && state["line"] == line
        && line > 0
        && state["comments"]["totalCount"] == count
}

pub(super) fn belongs_to(comment: &Value, repo: &str, pull: &str) -> bool {
    comment["pull_request_url"].as_str().is_some_and(|url| {
        url.eq_ignore_ascii_case(&format!("https://api.github.com/repos/{repo}/pulls/{pull}"))
    })
}

pub(super) async fn threads(
    repo: &str,
    pull: &str,
    head: &str,
) -> Result<(Vec<GithubReviewThread>, bool)> {
    read::number(pull)?;
    let endpoint = format!("pulls/{pull}/comments?per_page=100&sort=created&direction=asc");
    let data = cli::get(repo, &endpoint).await?;
    let rows = data.as_array().ok_or(CHANGED)?;
    let mut threads = Vec::new();
    let mut roots = HashMap::new();
    // REST identifies a conversation by the top-level comment, even when two
    // conversations share a line. Collect roots first for tied timestamps.
    for row in rows {
        if !belongs_to(row, repo, pull) {
            return Err(CHANGED.into());
        }
        if row["in_reply_to_id"].is_null() {
            let id = row["id"].as_u64().filter(|n| *n > 0).ok_or(CHANGED)?;
            if roots.insert(id, threads.len()).is_some() {
                return Err(CHANGED.into());
            }
            let line = serde_json::from_value(row["line"].clone())?;
            let original_line = serde_json::from_value(row["original_line"].clone())?;
            threads.push(GithubReviewThread {
                resolution: None,
                id: id.to_string(),
                path: string(&row["path"])?,
                updated_at: string(&row["updated_at"])?,
                line,
                original_line,
                outdated: line.is_none() && original_line.is_some(),
                diff_hunk: string(&row["diff_hunk"])?,
                comments: Vec::new(),
            });
        }
    }
    for row in rows {
        let id = row["id"].as_u64().filter(|n| *n > 0).ok_or(CHANGED)?;
        let root = if row["in_reply_to_id"].is_null() {
            id
        } else {
            row["in_reply_to_id"].as_u64().ok_or(CHANGED)?
        };
        let thread = &mut threads[*roots.get(&root).ok_or(CHANGED)?];
        let comment = GithubReviewComment {
            id: id.to_string(),
            author: row["user"]["login"].as_str().unwrap_or_default().to_owned(),
            body: string(&row["body"])?,
            created_at: string(&row["created_at"])?,
            updated_at: string(&row["updated_at"])?,
        };
        if root == id {
            thread.comments.insert(0, comment);
        } else {
            thread.comments.push(comment);
        }
    }
    // Keep REST discussions and replies available if GraphQL is unavailable.
    if !threads.is_empty()
        && let Ok(states) = states(repo, pull, head).await
    {
        for row in rows {
            if let Some(index) = row["id"].as_u64().and_then(|id| roots.get(&id))
                && let Some(state) = row["node_id"].as_str().and_then(|id| states.get(id))
                && let Some(resolved) = state["isResolved"].as_bool()
                && let Some(node_id) = state["id"].as_str().filter(|id| !id.trim().is_empty())
            {
                let thread = &mut threads[*index];
                // Reply edits and replacements can leave the root and count unchanged.
                let snapshot = serde_json::to_vec(&(node_id, &thread.comments))?;
                thread.resolution = Some(GithubResolution {
                    node_id: node_id.to_owned(),
                    revision: Sha256::digest(snapshot)
                        .iter()
                        .map(|byte| format!("{byte:02x}"))
                        .collect(),
                    resolved,
                    can_resolve: thread.line.is_some_and(|line| {
                        eligible(state, &thread.path, line, thread.comments.len())
                    }),
                });
            }
        }
    }
    Ok((threads, rows.len() == 100))
}

pub(super) async fn verify_root(
    repo: &str,
    pull: &str,
    thread: &str,
    path: &str,
    original_body: &str,
    updated_at: &str,
) -> Result<u64> {
    read::number(pull)?;
    let id = read::number(thread)?;
    let root = cli::get(repo, &format!("pulls/comments/{id}")).await?;
    if root["id"] != id
        || !root["in_reply_to_id"].is_null()
        || !belongs_to(&root, repo, pull)
        || root["path"] != path
        || root["body"] != original_body
        || updated_at.is_empty()
        || root["updated_at"] != updated_at
    {
        return Err(CHANGED.into());
    }
    Ok(id)
}

pub(super) async fn resolve(node: &str) -> Result<Value> {
    let response = cli::graphql(json!({
        "query":"mutation ResolveDiscussion($id:ID!) {
            resolveReviewThread(input:{threadId:$id}) { thread { id isResolved } }
        }",
        "variables":{"id":node}
    }))
    .await?;
    let thread = &response["data"]["resolveReviewThread"]["thread"];
    if !response["errors"].is_null() || thread["id"] != node || thread["isResolved"] != true {
        return Err(
            "GitHub did not confirm resolution. Check the discussion before retrying.".into(),
        );
    }
    Ok(json!({"number":null}))
}
