use super::{CHANGED, Issue, Pull, Result, Run, Value, cli, json, lines, read, reviews};
use read::{current, path, verify_head};
use tuki_protocol::{GithubReceipt, GithubWrite};

pub(super) enum Mutation {
    Rest {
        method: &'static str,
        path: String,
        body: Option<Value>,
        reply_to: Option<u64>,
    },
    Resolve(String),
    Start {
        pull: String,
        payload: Value,
    },
}

impl Mutation {
    pub(super) async fn send(self, repo: &str) -> Result<GithubReceipt> {
        let (method, path, body, reply_to) = match self {
            Self::Resolve(node) => {
                reviews::resolve(&node).await?;
                return Ok(GithubReceipt::default());
            }
            Self::Start { pull, payload } => {
                let response = cli::api(
                    repo,
                    "POST",
                    &format!("pulls/{pull}/comments"),
                    Some(payload.clone()),
                )
                .await?;
                if !reviews::belongs_to(&response, repo, &pull)
                    || !response["in_reply_to_id"].is_null()
                    || response["id"].as_u64().is_none_or(|id| id == 0)
                    || ["commit_id", "path", "line", "side", "body"]
                        .iter()
                        .any(|key| response[*key] != payload[*key])
                {
                    return Err("GitHub did not confirm the line comment. Check the discussion before retrying.".into());
                }
                return Ok(GithubReceipt::default());
            }
            Self::Rest {
                method,
                path,
                body,
                reply_to,
            } => (method, path, body, reply_to),
        };
        let response = cli::api(repo, method, &path, body).await?;
        if method == "PUT" && response["merged"] != true {
            return Err("GitHub did not merge the pull request. Review the current checks and restrictions.".into());
        }
        if let Some(root) = reply_to
            && (response["in_reply_to_id"] != root
                || response["id"]
                    .as_u64()
                    .is_none_or(|id| id == 0 || id == root))
        {
            return Err(
                "GitHub did not confirm the reply. Check the thread before retrying.".into(),
            );
        }
        Ok(GithubReceipt {
            number: response["number"].as_u64(),
            state: Some(response["state"].as_str().map(str::to_owned)),
            merged: Some(response["merged"].as_bool()),
        })
    }
}

fn comment(body: &str) -> Result<()> {
    if body.trim().is_empty() || body.len() > 32_000 {
        return Err("Enter a comment up to 32 KB.".into());
    }
    Ok(())
}

fn title_body(title: &str, body: &str) -> Result<()> {
    if title.trim().is_empty()
        || title.len() > 256
        || title.contains(['\r', '\n'])
        || body.len() > 32_000
    {
        return Err(
            "Supply a single-line title up to 256 bytes and a description up to 32 KB.".into(),
        );
    }
    Ok(())
}

pub(super) fn validate_pull(title: &str, body: &str, branch: &str, base: &str) -> Result<()> {
    title_body(title, body)?;
    if [branch, base].iter().any(|v| {
        v.is_empty()
            || v.len() > 255
            || v.starts_with('/')
            || v.contains("..")
            || v.contains([':', '?', '#', '%', '{', '}', '\\'])
            || v.contains(char::is_whitespace)
    }) || branch == base
    {
        return Err("Choose two different branches in the same GitHub repository.".into());
    }

    Ok(())
}

async fn reviewed_pull(repo: &str, id: &str, head: &str, base: &str) -> Result<Value> {
    let data = cli::get(repo, &path(Pull, id)?).await?;
    let pull = read::item(Pull, &data)?;
    if pull.id != id || head.is_empty() || pull.head != head {
        return Err(CHANGED.into());
    }
    if pull.state != "open" || base.is_empty() || pull.base != base {
        return Err(CHANGED.into());
    }
    Ok(data)
}

pub(super) async fn prepare(repo: &str, change: GithubWrite) -> Result<Mutation> {
    use GithubWrite::*;
    let (method, endpoint, payload) = match change {
        CreateIssue { title, body } => {
            title_body(&title, &body)?;
            (
                "POST",
                "issues".into(),
                json!({ "title":title,"body":body }),
            )
        }
        CreatePull {
            title,
            body,
            branch,
            base,
            head,
            draft,
        } => {
            validate_pull(&title, &body, &branch, &base)?;
            let reference = cli::get(repo, &format!("git/ref/heads/{branch}")).await?;
            if head.is_empty() || reference["object"]["sha"] != head {
                return Err(
                    "Publish the current branch and refresh before creating a pull request.".into(),
                );
            }
            (
                "POST",
                "pulls".into(),
                json!({"title":title,"body":body,"base":base,"head":branch,"draft":draft}),
            )
        }
        Update {
            kind,
            id,
            title,
            body,
            state,
            updated_at,
        } => {
            title_body(&title, &body)?;
            if kind == Run || !matches!(state.as_str(), "open" | "closed") || updated_at.is_empty()
            {
                return Err("Choose an open or closed issue or pull request.".into());
            }
            let latest = current(repo, kind, &id).await?;
            if latest.state == "merged" || latest.updated_at != updated_at {
                return Err(CHANGED.into());
            }
            (
                "PATCH",
                path(kind, &id)?,
                json!({"title":title,"body":body,"state":state}),
            )
        }
        Comment { id, body } => {
            comment(&body)?;
            (
                "POST",
                format!("{}/comments", path(Issue, &id)?),
                json!({"body":body}),
            )
        }
        Reply {
            id,
            thread_id,
            head,
            path,
            original_body,
            updated_at,
            body,
        } => {
            comment(&body)?;
            let root =
                reviews::verify_root(repo, &id, &thread_id, &path, &original_body, &updated_at)
                    .await?;
            if verify_head(repo, Pull, &id, &head).await?.state != "open" {
                return Err(CHANGED.into());
            }
            return Ok(Mutation::Rest {
                method: "POST",
                path: format!("pulls/{id}/comments/{root}/replies"),
                body: Some(json!({"body":body})),
                reply_to: Some(root),
            });
        }
        StartDiscussion {
            id,
            head,
            target,
            body,
        } => {
            comment(&body)?;
            if !lines::changed(repo, &id, &head)
                .await?
                .lines
                .contains(&target)
            {
                return Err(CHANGED.into());
            }
            return Ok(Mutation::Start {
                pull: id,
                payload: json!({"commit_id":head,"path":target.path,"side":target.side,"line":target.line,"body":body}),
            });
        }
        ResolveDiscussion {
            id,
            head,
            thread_id,
            path,
            line,
            original_body,
            updated_at,
            comment_count,
            revision,
        } => {
            let (threads, _) = reviews::threads(repo, &id, &head).await?;
            let thread = threads
                .into_iter()
                .find(|thread| thread.id == thread_id)
                .ok_or(CHANGED)?;
            let state = thread.resolution.ok_or(CHANGED)?;
            if !state.can_resolve
                || state.revision != revision
                || thread.path != path
                || thread.line != Some(line)
                || thread.updated_at != updated_at
                || thread.comments.len() != comment_count as usize
                || thread
                    .comments
                    .first()
                    .is_none_or(|root| root.body != original_body)
            {
                return Err(CHANGED.into());
            }
            lines::check_open(repo, &id, &head).await?;
            return Ok(Mutation::Resolve(state.node_id));
        }
        Review {
            id,
            head,
            base,
            event,
            body,
        } => {
            if !matches!(event.as_str(), "APPROVE" | "REQUEST_CHANGES" | "COMMENT")
                || body.len() > 32_000
                || (event != "APPROVE" && body.trim().is_empty())
            {
                return Err("Choose a valid review and explain any requested changes.".into());
            }
            reviewed_pull(repo, &id, &head, &base).await?;
            (
                "POST",
                format!("pulls/{id}/reviews"),
                json!({"event":event,"commit_id":head,"body":body}),
            )
        }
        Merge {
            id,
            head,
            base,
            method,
        } => {
            if !matches!(method.as_str(), "merge" | "squash" | "rebase") {
                return Err(CHANGED.into());
            }
            let pull = reviewed_pull(repo, &id, &head, &base).await?;
            if pull["draft"] != false {
                return Err("Check the draft status before merging.".into());
            }
            match pull["mergeable"].as_bool() {
                Some(true) => {}
                Some(false) => return Err("Resolve merge conflicts before merging.".into()),
                None => {
                    return Err(
                        "GitHub is computing mergeability. Refresh and review again.".into(),
                    );
                }
            }
            (
                "PUT",
                format!("pulls/{id}/merge"),
                json!({"sha":head,"merge_method":method}),
            )
        }
        Rerun { id, head, attempt } => {
            let run = verify_head(repo, Run, &id, &head).await?;
            if attempt == 0
                || run.attempt != attempt
                || !matches!(run.state.as_str(), "failure" | "timed_out" | "cancelled")
            {
                return Err(CHANGED.into());
            }
            (
                "POST",
                format!("actions/runs/{id}/rerun-failed-jobs"),
                Value::Null,
            )
        }
    };
    Ok(Mutation::Rest {
        method,
        path: endpoint,
        body: (!payload.is_null()).then_some(payload),
        reply_to: None,
    })
}
