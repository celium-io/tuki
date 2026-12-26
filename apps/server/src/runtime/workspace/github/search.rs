use super::{CHANGED, Result, cli, json};
use tuki_protocol::GithubPullMatch;

const SEARCH: &str = r#"query SearchPulls($query: String!) {
  search(query: $query, type: ISSUE, first: 20) {
    nodes { ... on PullRequest { number title state repository { nameWithOwner } } }
  }
}"#;

pub(super) async fn pulls(repo: &str, title: &str) -> Result<Vec<GithubPullMatch>> {
    // Keep the phrase inside the quoted title. A qualifier in the search box
    // must never broaden the search to another repository or a closed pull.
    if title.trim().is_empty()
        || title.chars().count() > 120
        || title.contains(['"', '\\'])
        || title.contains(char::is_control)
    {
        return Err(
            "Use a search phrase of up to 120 characters without quotes or backslashes.".into(),
        );
    }
    let query = format!(r#"repo:{repo} is:pr is:open in:title "{}""#, title.trim());
    let response = cli::graphql(json!({"query":SEARCH, "variables":{"query":query}})).await?;
    let nodes = response["data"]["search"]["nodes"]
        .as_array()
        .ok_or(CHANGED)?;
    if !response["errors"].is_null() || nodes.len() > 20 {
        return Err(CHANGED.into());
    }
    let mut pulls: Vec<GithubPullMatch> = Vec::with_capacity(nodes.len());
    for node in nodes {
        let number = node["number"].as_u64().filter(|n| *n > 0).ok_or(CHANGED)?;
        let id = number.to_string();
        if node["state"] != "OPEN"
            || !node["repository"]["nameWithOwner"]
                .as_str()
                .is_some_and(|name| name.eq_ignore_ascii_case(repo))
            || pulls.iter().any(|item| item.id == id)
        {
            return Err(CHANGED.into());
        }
        let title = node["title"]
            .as_str()
            .filter(|t| !t.is_empty())
            .ok_or(CHANGED)?;
        pulls.push(GithubPullMatch {
            id,
            title: title.to_owned(),
        });
    }
    Ok(pulls)
}
