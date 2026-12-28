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

pub(super) async fn changed(repo: &str, id: &str, head: &str) -> Result<GithubReviewLines> {
    check_open(repo, id, head).await?;
    let data = cli::get(repo, &format!("pulls/{id}/files?per_page=100")).await?;
    check_open(repo, id, head).await?;
    let rows = data.as_array().ok_or(CHANGED)?;
    let mut result = GithubReviewLines {
        rows: vec![],
        lines: Vec::new(),
        partial: rows.len() >= 100,
    };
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

fn collect(path: &str, patch: &str, result: &mut GithubReviewLines) -> Result<()> {
    let mut old = 0u32;
    let mut new = 0u32;
    for row in patch.lines() {
        if result.lines.len() >= 250 || result.rows.len() >= 2000 {
            result.partial = true;
            break;
        }
        if row.len() > 2048 && (row.starts_with("@@") || row.starts_with(' ')) {
            result.partial = true;
            break;
        }
        if let Some(header) = row.strip_prefix("@@ -") {
            result.rows.push(Context(row.to_owned()));
            let (left, right) = header.split_once(" +").ok_or(CHANGED)?;
            old = left.split(',').next().ok_or(CHANGED)?.parse()?;
            new = right.split([',', ' ']).next().ok_or(CHANGED)?.parse()?;
            continue;
        }
        let (line, side) = match row.as_bytes().first() {
            Some(b'-') => (old, "LEFT"),
            Some(b'+') => (new, "RIGHT"),
            Some(b' ') => {
                result.rows.push(Context(row.to_owned()));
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
        if row.len() > 2048 {
            result.partial = true;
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
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changed_lines_follow_each_side_and_reset_at_hunks() -> Result<()> {
        let mut result = GithubReviewLines {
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
