use super::{CHANGED, GithubKind, Issue, Pull, Result, Run, Value, cli, json, reviews, string};
use cli::get;
use tuki_protocol::{
    GithubConversation, GithubDetail, GithubEntry, GithubHistory, GithubItem, GithubRun,
};

pub(super) fn number(id: &str) -> Result<u64> {
    id.parse::<u64>()
        .ok()
        .filter(|_| !id.starts_with(['0', '+']))
        .ok_or_else(|| "Use a positive GitHub item number.".into())
}

pub(super) fn path(kind: GithubKind, id: &str) -> Result<String> {
    number(id)?;
    Ok(format!("{}/{id}", section(kind)))
}

fn section(kind: GithubKind) -> &'static str {
    match kind {
        Issue => "issues",
        Pull => "pulls",
        Run => "actions/runs",
    }
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_owned()
}

fn rows(v: &Value) -> Result<&[Value]> {
    Ok(v.as_array().ok_or("Unexpected GitHub response.")?)
}

pub(super) fn item(kind: GithubKind, v: &Value) -> Result<GithubItem> {
    let run = kind == Run;
    let field = if run { "id" } else { "number" };
    if kind == Issue && v["pull_request"].is_object() {
        return Err("Open this item under Pull requests.".into());
    }
    let status = if run {
        v["conclusion"]
            .as_str()
            .unwrap_or_else(|| v["status"].as_str().unwrap_or("unknown"))
    } else if !v["merged_at"].is_null() {
        "merged"
    } else {
        v["state"].as_str().ok_or("Missing GitHub state.")?
    };
    Ok(GithubItem {
        id: v[field]
            .as_u64()
            .ok_or("Missing GitHub item number.")?
            .to_string(),
        title: text(&v[if run { "display_title" } else { "title" }]),
        author: text(&v[if run { "actor" } else { "user" }]["login"]),
        updated_at: text(&v["updated_at"]),
        state: status.to_owned(),
        head: if run {
            text(&v["head_sha"])
        } else {
            text(&v["head"]["sha"])
        },
        base: text(&v["base"]["ref"]),
        branch: if run {
            text(&v["head_branch"])
        } else {
            text(&v["head"]["ref"])
        },
        attempt: v["run_attempt"].as_u64().unwrap_or_default().try_into()?,
    })
}

pub(super) async fn list(
    repo: &str,
    kind: GithubKind,
    page: u32,
    state: &str,
) -> Result<tuki_protocol::GithubPage> {
    if !(1..=1000).contains(&page) || !matches!(state, "open" | "closed" | "all") {
        return Err("Choose a valid page and filter.".into());
    }
    let params = if kind == Run {
        String::new()
    } else {
        format!("&sort=updated&direction=desc&state={state}")
    };
    let data = get(
        repo,
        &format!("{}?per_page=20&page={page}{params}", section(kind)),
    )
    .await?;
    let values = rows(if kind == Run {
        &data["workflow_runs"]
    } else {
        &data
    })?;
    let items = values
        .iter()
        .filter(|v| kind != Issue || v["pull_request"].is_null())
        .map(|v| item(kind, v))
        .collect::<Result<Vec<_>>>()?;
    Ok(tuki_protocol::GithubPage {
        items,
        more: values.len() == 20,
    })
}

pub(super) async fn current(repo: &str, kind: GithubKind, id: &str) -> Result<GithubItem> {
    let v = get(repo, &path(kind, id)?).await?;
    let result = item(kind, &v)?;
    if result.id != id {
        return Err(CHANGED.into());
    }
    Ok(result)
}

fn same_repository(repo: &str, row: &Value) -> bool {
    ["head", "base"]
        .iter()
        .all(|side| text(&row[*side]["repo"]["full_name"]).eq_ignore_ascii_case(repo))
}

pub(super) async fn follow_pull(repo: &str, id: &str) -> Result<GithubItem> {
    let row = get(repo, &path(Pull, id)?).await?;
    let pull = item(Pull, &row)?;
    if pull.id != id || pull.state != "open" || !same_repository(repo, &row) {
        return Err("Follow-up requires an open pull request within this repository.".into());
    }
    Ok(pull)
}

pub(in crate::runtime) async fn branch_pulls(repo: &str, branch: &str) -> Result<Vec<GithubItem>> {
    let owner = repo.split_once('/').ok_or(CHANGED)?.0;
    let mut url = reqwest::Url::parse("https://github.com/")?;
    url.query_pairs_mut()
        .append_pair("head", &format!("{owner}:{branch}"));
    let data = get(
        repo,
        &format!(
            "pulls?state=open&per_page=100&{}",
            url.query().ok_or(CHANGED)?
        ),
    )
    .await?;
    let rows = rows(&data)?;
    if rows.len() >= 100 {
        return Err(CHANGED.into());
    }
    rows.iter()
        .map(|row| {
            let pull = item(Pull, row)?;
            if pull.state != "open" || !same_repository(repo, row) || pull.branch != branch {
                return Err(CHANGED.into());
            }
            Ok(pull)
        })
        .collect()
}

pub(in crate::runtime) async fn lookup_pull(repo: &str, id: &str) -> Result<Option<GithubItem>> {
    let (pull, _) = linked_pull(repo, id).await?;
    Ok((pull.state == "open").then_some(pull))
}

pub(in crate::runtime) async fn linked_pull(
    repo: &str,
    id: &str,
) -> Result<(GithubItem, Option<u64>)> {
    let data = get(repo, &path(Pull, id)?).await?;
    let pull = item(Pull, &data)?;
    if pull.id != id || !text(&data["base"]["repo"]["full_name"]).eq_ignore_ascii_case(repo) {
        return Err(CHANGED.into());
    }
    // Comments and labels can update an old PR after a thread is reopened.
    let closed = &data[if pull.state == "merged" {
        "merged_at"
    } else {
        "closed_at"
    }];
    let at = closed
        .as_str()
        .and_then(|s| s.parse::<jiff::Timestamp>().ok())
        .and_then(|stamp| u64::try_from(stamp.as_millisecond()).ok());
    Ok((pull, at))
}

fn elapsed(start: &str, end: &str) -> Option<u32> {
    let start = start.parse::<jiff::Timestamp>().ok()?;
    let end = end.parse::<jiff::Timestamp>().ok()?;
    (end.as_second() - start.as_second()).try_into().ok()
}

pub(super) fn workflow_run(
    repo: &str,
    workflow_id: &str,
    branch: &str,
    value: &Value,
) -> Result<GithubRun> {
    let run = item(Run, value)?;
    let workflow = value["workflow_id"]
        .as_u64()
        .filter(|n| *n > 0)
        .ok_or(CHANGED)?
        .to_string();
    if run.id == "0"
        || run.attempt == 0
        || !text(&value["repository"]["full_name"]).eq_ignore_ascii_case(repo)
        || (!workflow_id.is_empty() && workflow != workflow_id)
        || (!branch.is_empty() && run.branch != branch)
    {
        return Err(CHANGED.into());
    }
    let started_at = text(&value["run_started_at"]);
    let duration_seconds = if value["status"] == "completed" {
        elapsed(&started_at, &run.updated_at)
    } else {
        None
    };
    Ok(GithubRun {
        url: format!(
            "https://github.com/{repo}/actions/runs/{}/attempts/{}",
            run.id, run.attempt
        ),
        id: run.id,
        workflow_id: workflow,
        workflow: text(&value["name"]),
        title: run.title,
        branch: run.branch,
        head: run.head,
        attempt: run.attempt,
        state: run.state,
        started_at,
        duration_seconds,
    })
}

pub(super) async fn history(
    repo: &str,
    workflow_id: &str,
    branch: &str,
    page: u32,
) -> Result<GithubHistory> {
    if !(1..=1000).contains(&page) || branch.len() > 255 || branch.contains(char::is_control) {
        return Err("Choose a valid page and branch.".into());
    }
    let section = if workflow_id.is_empty() {
        "actions/runs".to_owned()
    } else {
        format!("actions/workflows/{}/runs", number(workflow_id)?)
    };
    let mut url = reqwest::Url::parse("https://api.github.com")?;
    url.query_pairs_mut()
        .append_pair("per_page", "30")
        .append_pair("page", &page.to_string());
    if !branch.is_empty() {
        url.query_pairs_mut().append_pair("branch", branch);
    }
    let data = get(
        repo,
        &format!("{section}?{}", url.query().unwrap_or_default()),
    )
    .await?;
    let runs = rows(&data["workflow_runs"])?;
    let mut items: Vec<GithubRun> = Vec::with_capacity(runs.len());
    for value in runs {
        let row = workflow_run(repo, workflow_id, branch, value)?;
        if let Some(previous) = items.iter_mut().find(|r| r.id == row.id) {
            if row.attempt > previous.attempt {
                *previous = row;
            }
        } else {
            items.push(row);
        }
    }
    let more = data["total_count"]
        .as_u64()
        .map_or(runs.len() == 30, |count| count > u64::from(page) * 30);
    Ok(GithubHistory { items, more })
}

pub(super) use tuki_protocol::GithubCheck as Check;

fn reports(data: &Value) -> Result<Vec<Check>> {
    rows(data)?
        .iter()
        .map(|v| {
            let name = string(&v["name"])?;
            let status = v["conclusion"]
                .as_str()
                .or_else(|| v["status"].as_str())
                .unwrap_or("unknown");
            let url = ["html_url", "details_url"]
                .into_iter()
                .filter_map(|key| v[key].as_str())
                .filter_map(|raw| reqwest::Url::parse(raw).ok())
                .find(|url| {
                    url.scheme() == "https"
                        && url.host_str() == Some("github.com")
                        && url.username().is_empty()
                        && url.password().is_none()
                })
                .map(String::from);
            Ok(Check {
                url,
                name: name.to_owned(),
                status: status.to_owned(),
            })
        })
        .collect()
}

fn check_page(v: &Value, statuses: bool) -> Result<Vec<Check>> {
    let mut checks = if statuses {
        rows(&v["statuses"])?
            .iter()
            .map(|row| {
                let state = string(&row["state"])?;
                if !matches!(state.as_str(), "success" | "pending" | "failure" | "error") {
                    return Err(CHANGED.into());
                }
                Ok(Check {
                    name: format!("{} (commit status)", string(&row["context"])?),
                    status: state,
                    url: None,
                })
            })
            .collect::<Result<Vec<_>>>()?
    } else {
        reports(&v["check_runs"])?
    };
    let total = v["total_count"].as_u64();
    if total.is_some_and(|n| n > checks.len() as u64) || (total.is_none() && checks.len() >= 100) {
        // The aggregate can reveal a failed or pending context beyond this page.
        if statuses
            && let Some(state @ ("failure" | "pending")) = v["state"].as_str()
            && !checks
                .iter()
                .any(|c| c.status == state || (state == "failure" && c.status == "error"))
        {
            checks.push(Check {
                name: "Other commit statuses".into(),
                status: state.to_owned(),
                url: None,
            });
        }
        checks.push(Check {
            name: "More checks on GitHub".into(),
            url: None,
            status: "not displayed".into(),
        });
    }
    Ok(checks)
}

pub(super) async fn checks(repo: &str, sha: &str) -> Result<Vec<Check>> {
    if sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(CHANGED.into());
    }
    let runs = format!("commits/{sha}/check-runs?per_page=100");
    let statuses = format!("commits/{sha}/status?per_page=100");
    let (runs, statuses) = tokio::join!(get(repo, &runs), get(repo, &statuses));
    let mut checks = Vec::new();
    for (response, legacy, label) in [
        (runs, false, "Check runs"),
        (statuses, true, "Commit statuses"),
    ] {
        match response.and_then(|v| check_page(&v, legacy)) {
            Ok(page) => checks.extend(page),
            Err(_) => checks.push(Check {
                name: format!("{label} unavailable. Verify access on GitHub."),
                status: "unknown".into(),
                url: None,
            }),
        }
    }
    Ok(checks)
}

pub(super) async fn conversation(
    repo: &str,
    id: &str,
    head: &str,
    before: Option<&str>,
) -> Result<GithubConversation> {
    if before.is_some_and(|s| s.is_empty() || s.len() > 1024) {
        return Err(CHANGED.into());
    }
    let (owner, name) = repo.split_once('/').ok_or(CHANGED)?;
    let number = number(id)?;
    let response = cli::graphql(json!({
        "query": "query PullConversation($owner:String!, $name:String!, $number:Int!, $before:String) {
            repository(owner:$owner,name:$name) {
                nameWithOwner
                pullRequest(number:$number) {
                    number headRefOid
                    timelineItems(last:30, before:$before, itemTypes:[ISSUE_COMMENT, PULL_REQUEST_REVIEW]) {
                        pageInfo { hasPreviousPage startCursor }
                        nodes {
                            ... on IssueComment { id author { login } createdAt body }
                            ... on PullRequestReview { id author { login } submittedAt state body }
                        }
                    }
                }
            }
        }",
        "variables": {"owner":owner, "name":name, "number":number, "before":before}
    }))
    .await?;
    let source = &response["data"]["repository"];
    let pull = &source["pullRequest"];
    if !response["errors"].is_null()
        || !string(&source["nameWithOwner"])?.eq_ignore_ascii_case(repo)
        || pull["number"] != number
        || pull["headRefOid"] != head
    {
        return Err(CHANGED.into());
    }
    let timeline = &pull["timelineItems"];
    let info = &timeline["pageInfo"];
    let previous = if info["hasPreviousPage"].as_bool().ok_or(CHANGED)? {
        let cursor = string(&info["startCursor"])?;
        if cursor.is_empty() || Some(cursor.as_str()) == before {
            return Err(CHANGED.into());
        }
        Some(cursor)
    } else {
        None
    };
    let entries = rows(&timeline["nodes"])?
        .iter()
        .map(|v| {
            Ok(GithubEntry {
                id: string(&v["id"])?,
                author: v["author"]["login"]
                    .as_str()
                    .unwrap_or("Deleted user")
                    .to_owned(),
                time: v["submittedAt"]
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| text(&v["createdAt"])),
                state: text(&v["state"]),
                body: text(&v["body"]),
            })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(GithubConversation {
        entries,
        before: previous,
    })
}

fn comments(data: &Value) -> Result<Vec<String>> {
    Ok(rows(data)?
        .iter()
        .map(|c| {
            format!(
                "{}{} · {}",
                text(&c["user"]["login"]),
                c["state"]
                    .as_str()
                    .map(|s| format!(" · {s}"))
                    .unwrap_or_default(),
                text(&c["body"])
            )
        })
        .collect())
}

pub(super) async fn detail(repo: &str, kind: GithubKind, id: &str) -> Result<GithubDetail> {
    let v = get(repo, &path(kind, id)?).await?;
    let item = item(kind, &v)?;
    if item.id != id
        || (kind == Pull && !text(&v["base"]["repo"]["full_name"]).eq_ignore_ascii_case(repo))
    {
        return Err(CHANGED.into());
    }
    let mut result = GithubDetail {
        draft: v["draft"].as_bool(),
        mergeable: v["mergeable"].as_bool(),
        conversation: None,
        local_checks: None,
        issue_revision: if kind == Issue {
            super::draft::revision(repo, &item, &v)?
        } else {
            None
        },
        item,
        body: text(&v["body"]),
        comments: Vec::new(),
        checks: Vec::new(),
        review_threads: None,
        more_review_threads: None,
    };
    if kind == Run {
        let jobs = get(repo, &format!("actions/runs/{id}/jobs?per_page=100")).await?;
        result.checks = reports(&jobs["jobs"])?;
    } else {
        if kind == Pull {
            let (timeline, status, threads) = tokio::join!(
                conversation(repo, id, &result.item.head, None),
                checks(repo, &result.item.head),
                reviews::threads(repo, id, &result.item.head)
            );
            result.conversation = timeline.ok();
            if let Ok((threads, more)) = threads {
                result.review_threads = Some(threads);
                result.more_review_threads = Some(more);
            }
            result.checks = status?;
        }
        if result.conversation.is_none() {
            let notes = get(repo, &format!("issues/{id}/comments?per_page=30")).await?;
            result.comments = comments(&notes)?;
            if kind == Pull {
                let summaries = get(repo, &format!("pulls/{id}/reviews?per_page=30")).await?;
                result.comments.extend(comments(&summaries)?);
            }
        }
    }
    Ok(result)
}

pub(super) async fn verify_head(
    repo: &str,
    kind: GithubKind,
    id: &str,
    head: &str,
) -> Result<GithubItem> {
    let item = current(repo, kind, id).await?;
    if head.is_empty() || item.head != head {
        return Err(CHANGED.into());
    }
    Ok(item)
}
