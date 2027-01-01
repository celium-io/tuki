//! A review line comes from a file's patch on GitHub, never the local checkout.
use super::{CHANGED, Result, cli, read, string};
use tuki_protocol::{
    GithubPatchRow::{Change, Context},
    GithubReviewLine, GithubReviewLines,
};

pub(super) async fn check_open(repo: &str, id: &str, head: &str) -> Result<()> {
    let item = read::lookup_pull(repo, id).await?.ok_or(CHANGED)?;
    if head.is_empty() || item.head != head {
        return Err(CHANGED.into());
    }
    Ok(())
}

pub(super) async fn changed(
    repo: &str,
    id: &str,
    head: &str,
    page: Option<u32>,
) -> Result<GithubReviewLines> {
    let number = page.unwrap_or(1);
    if !(1..=30).contains(&number) {
        return Err(CHANGED.into());
    }
    check_open(repo, id, head).await?;
    let mut endpoint = format!("pulls/{id}/files?per_page=100");
    if number > 1 {
        endpoint.push_str(&format!("&page={number}"));
    }
    let data = cli::get(repo, &endpoint).await?;
    check_open(repo, id, head).await?;
    let rows = data.as_array().ok_or(CHANGED)?;
    let mut result = GithubReviewLines {
        files: None,
        next: None,
        rows: vec![],
        lines: Vec::new(),
        partial: rows.len() >= 100,
    };
    // Paged viewers parse the canonical patch once. Keep the bounded line
    // excerpt for older callers that didn't request a page.
    if page.is_some() {
        result.next = (rows.len() == 100 && number < 30).then_some(number + 1);
        result.partial = rows.len() == 100 && number == 30;
        let mut files = Vec::new();
        for row in rows {
            let path = string(&row["filename"])?;
            let patch = row["patch"]
                .as_str()
                .filter(|_| path.len() <= 1024)
                .map(str::to_owned);
            result.partial |= patch.is_none();
            files.push(tuki_protocol::PullPatch { path, patch });
        }
        result.files = Some(files);
        return Ok(result);
    }
    for row in rows {
        if result.lines.len() >= 250 || result.rows.len() >= 2000 {
            result.partial = true;
            break;
        }
        let path = string(&row["filename"])?;
        if let Some(patch) = row["patch"].as_str() {
            if path.len() > 1024 {
                result.partial = true;
                continue;
            }
            result.rows.push(Context(path.clone()));
            collect(&path, patch, &mut result)?;
        } else {
            result.partial = true;
        }
    }
    Ok(result)
}

pub(super) async fn contains(
    repo: &str,
    id: &str,
    head: &str,
    target: &GithubReviewLine,
) -> Result<bool> {
    let mut page = Some(1);
    while let Some(number) = page {
        let result = changed(repo, id, head, Some(number)).await?;
        for file in result.files.unwrap_or_default() {
            if file.path == target.path {
                return Ok(file
                    .patch
                    .is_some_and(|patch| matches_target(&patch, target)));
            }
        }
        page = result.next;
    }
    Ok(false)
}

fn matches_target(patch: &str, target: &GithubReviewLine) -> bool {
    let mut result = GithubReviewLines {
        rows: vec![],
        lines: vec![],
        files: None,
        next: None,
        partial: false,
    };
    collect_rows(&target.path, patch, &mut result, Some(target)).unwrap_or(false)
}

fn collect(path: &str, patch: &str, result: &mut GithubReviewLines) -> Result<()> {
    collect_rows(path, patch, result, None).map(|_| ())
}

fn collect_rows(
    path: &str,
    patch: &str,
    result: &mut GithubReviewLines,
    target: Option<&GithubReviewLine>,
) -> Result<bool> {
    let mut old = 0u32;
    let mut new = 0u32;
    for row in patch.lines() {
        if result.lines.len() >= 250 || result.rows.len() >= 2000 {
            result.partial = true;
            break;
        }
        if target.is_none() && row.len() > 2048 && (row.starts_with("@@") || row.starts_with(' ')) {
            result.partial = true;
            break;
        }
        if let Some(header) = row.strip_prefix("@@ -") {
            if target.is_none() {
                result.rows.push(Context(row.to_owned()));
            }
            let (left, right) = header.split_once(" +").ok_or(CHANGED)?;
            old = left.split(',').next().ok_or(CHANGED)?.parse()?;
            new = right.split([',', ' ']).next().ok_or(CHANGED)?.parse()?;
            continue;
        }
        let (line, side) = match row.as_bytes().first() {
            Some(b'-') => (old, "LEFT"),
            Some(b'+') => (new, "RIGHT"),
            Some(b' ') => {
                if target.is_none() {
                    result.rows.push(Context(row.to_owned()));
                }
                old = old.checked_add(1).ok_or(CHANGED)?;
                new = new.checked_add(1).ok_or(CHANGED)?;
                continue;
            }
            Some(b'\\') => continue,
            _ => return Err(CHANGED.into()),
        };
        if line == 0 || path.is_empty() {
            return Err(CHANGED.into());
        }
        if side == "LEFT" {
            old = old.checked_add(1).ok_or(CHANGED)?;
        } else {
            new = new.checked_add(1).ok_or(CHANGED)?;
        }
        if target.is_none() && row.len() > 2048 {
            result.partial = true;
            continue;
        }
        if let Some(target) = target {
            if target.line == line && target.side == side && target.text == row[1..] {
                return Ok(true);
            }
            continue;
        }
        result.rows.push(Change(result.lines.len()));
        result.lines.push(GithubReviewLine {
            path: path.to_owned(),
            line,
            side: side.into(),
            text: row[1..].into(),
        });
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discussion_beyond_the_excerpt_checks_the_original_side_and_text() {
        let patch = format!("@@ -0,0 +1,300 @@\n{}+last", "+earlier\n".repeat(299));
        let mut target = GithubReviewLine {
            path: "routes.txt".into(),
            side: "RIGHT".into(),
            line: 300,
            text: "last".into(),
        };
        assert!(matches_target(&patch, &target));
        target.side = "LEFT".into();
        assert!(!matches_target(&patch, &target));
        target.side = "RIGHT".into();
        target.text = "changed".into();
        assert!(!matches_target(&patch, &target));
        target.text = "a".repeat(4096);
        target.line = 2;
        let long = format!("@@ -1 +1,2 @@\n {}\n+{}", "b".repeat(3000), target.text);
        assert!(matches_target(&long, &target));
        target.text.pop();
        assert!(!matches_target(&long, &target));
    }

    #[test]
    fn changed_lines_follow_each_side_and_reset_at_hunks() -> Result<()> {
        let mut result = GithubReviewLines {
            files: None,
            next: None,
            rows: vec![],
            lines: vec![],
            partial: false,
        };
        collect(
            "a",
            "@@ -2,2 +3,3 @@ fn a()\n same\n-old\n+new\n++more\n\\ No newline at end of file\n@@ -9 +12,0 @@\n-last",
            &mut result,
        )?;
        assert_eq!(
            result
                .lines
                .iter()
                .map(|r| (r.line, r.side.as_str(), r.text.as_str()))
                .collect::<Vec<_>>(),
            [
                (3, "LEFT", "old"),
                (4, "RIGHT", "new"),
                (5, "RIGHT", "+more"),
                (9, "LEFT", "last")
            ]
        );
        assert!(collect("a", "+not in a hunk", &mut result).is_err());
        collect(
            "b",
            &format!("@@ -0,0 +1 @@\n+{}", "a".repeat(2048)),
            &mut result,
        )?;
        assert!(result.partial);
        assert_eq!(result.lines.len(), 4);
        Ok(())
    }
}
