use super::{CHANGED, GithubKind, Issue, Pull, Result, Run, Value, cli, json, reviews, string};
use cli::get;
use tuki_protocol::{GithubDetail, GithubHistory, GithubItem, GithubRun};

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

pub(super) async fn list(repo: &str, kind: GithubKind, page: u32, state: &str) -> Result<Value> {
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
    Ok(json!({"items":items,"more":values.len()==20}))
}

pub(super) async fn current(repo: &str, kind: GithubKind, id: &str) -> Result<GithubItem> {
    let v = get(repo, &path(kind, id)?).await?;
    let result = item(kind, &v)?;
    if result.id != id {
        return Err(CHANGED.into());
    }
    Ok(result)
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
            if pull.state != "open"
                || pull.branch != branch
                || !text(&row["base"]["repo"]["full_name"]).eq_ignore_ascii_case(repo)
            {
                return Err(CHANGED.into());
            }
            Ok(pull)
        })
        .collect()
}

pub(in crate::runtime) async fn lookup_pull(repo: &str, id: &str) -> Result<Option<GithubItem>> {
    let data = get(repo, &path(Pull, id)?).await?;
    let pull = item(Pull, &data)?;
    if pull.id != id || !text(&data["base"]["repo"]["full_name"]).eq_ignore_ascii_case(repo) {
        return Err(CHANGED.into());
    }
    Ok((pull.state == "open").then_some(pull))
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

pub(super) async fn checks(repo: &str, sha: &str) -> Result<Vec<Check>> {
    if sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(CHANGED.into());
    }
    let v = get(repo, &format!("commits/{sha}/check-runs?per_page=100")).await?;
    let mut checks = reports(&v["check_runs"])?;
    if v["total_count"]
        .as_u64()
        .is_some_and(|n| n > checks.len() as u64)
    {
        checks.push(Check {
            name: "More checks on GitHub".into(),
            url: None,
            status: "not displayed".into(),
        });
    }
    Ok(checks)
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
        let notes = get(repo, &format!("issues/{id}/comments?per_page=30")).await?;
        result.comments = comments(&notes)?;
        if kind == Pull {
            let endpoint = format!("pulls/{id}/reviews?per_page=30");
            let (summaries, status, threads) = tokio::join!(
                get(repo, &endpoint),
                checks(repo, &result.item.head),
                reviews::threads(repo, id, &result.item.head)
            );
            result.comments.extend(comments(&summaries?)?);
            if let Ok((threads, more)) = threads {
                result.review_threads = Some(threads);
                result.more_review_threads = Some(more);
            }
            result.checks = status.unwrap_or_else(|_| {
                vec![Check {
                    name: "Checks unavailable. Verify access on GitHub.".into(),
                    status: "unknown".into(),
                    url: None,
                }]
            });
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
