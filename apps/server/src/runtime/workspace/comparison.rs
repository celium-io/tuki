use super::{FileRevision, LIMIT, Path, Result, checked, git, project_context};
use base64::{Engine, engine::general_purpose::STANDARD};
use tokio::io::AsyncReadExt;
use tuki_protocol::FileComparison;

fn image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(&[255, 216, 255]) {
        Some("jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else {
        None
    }
}

fn decode(bytes: &[u8]) -> Option<(&'static str, String)> {
    if let Some(mime) = image(bytes) {
        return Some((
            "Image",
            format!("data:image/{mime};base64,{}", STANDARD.encode(bytes)),
        ));
    }
    if bytes.starts_with(&[255, 254]) || bytes.starts_with(&[254, 255]) {
        let (pairs, rest) = bytes[2..].as_chunks::<2>();
        let values: Vec<_> = pairs
            .iter()
            .map(|p| {
                if bytes[0] == 255 {
                    u16::from_le_bytes([p[0], p[1]])
                } else {
                    u16::from_be_bytes([p[0], p[1]])
                }
            })
            .collect();
        if !rest.is_empty() {
            return None;
        }
        return Some(("UTF-16", String::from_utf16(&values).ok()?));
    }
    if bytes.iter().any(|&b| b < 32 && !matches!(b, 9 | 10 | 13)) {
        return None;
    }
    Some(match std::str::from_utf8(bytes) {
        Ok(text) => ("UTF-8", text.into()),
        Err(_) => ("Latin-1", bytes.iter().copied().map(char::from).collect()),
    })
}

pub(super) fn compare(before: Option<&[u8]>, after: Option<&[u8]>) -> Option<FileComparison> {
    let before = match before {
        Some(data) => Some(decode(data)?),
        None => None,
    };
    let after = match after {
        Some(data) => Some(decode(data)?),
        None => None,
    };
    let mut formats = before.iter().chain(&after).map(|v| v.0);
    let format = formats.next()?;
    let format = match formats.next() {
        Some(second) if second != format => {
            if format == "Image" || second == "Image" {
                return None;
            }
            format!("{format} to {second}")
        }
        _ => format.into(),
    };
    Some(FileComparison {
        format,
        before: before.map(|x| x.1),
        after: after.map(|x| x.1),
    })
}

pub(super) async fn preview(
    root: &Path,
    path: &str,
    side: FileRevision,
    patch: &str,
) -> Result<Option<FileComparison>> {
    if patch.lines().any(|line| {
        line.starts_with("index ") && line.ends_with(" 120000") || line.ends_with("mode 120000")
    }) {
        return Ok(None);
    }
    let staged = side == FileRevision::Staged;
    let blob = async |prefix: &str| {
        git::bytes(
            root,
            &[
                "--no-lazy-fetch",
                "cat-file",
                "blob",
                &format!("{prefix}:./{path}"),
            ],
            None,
            false,
        )
        .await
    };
    let before = if patch.lines().any(|l| l.starts_with("new file mode ")) {
        None
    } else {
        Some(blob(if staged { "HEAD" } else { "" }).await?)
    };
    let after = if patch.lines().any(|l| l.starts_with("deleted file mode ")) {
        None
    } else if staged {
        Some(blob("").await?)
    } else {
        let file = checked(root, path)?;
        if root.join(path) != file {
            return Ok(None);
        }
        let file = tokio::task::spawn_blocking(move || project_context::regular(&file))
            .await??
            .ok_or("File no longer exists.")?;
        let mut data = vec![];
        tokio::fs::File::from_std(file)
            .take(LIMIT as u64 + 1)
            .read_to_end(&mut data)
            .await?;
        if data.len() > LIMIT {
            return Ok(None);
        }
        let oid = super::staging::blob(root, path, &data).await?;
        if !patch
            .lines()
            .any(|line| line.starts_with("index ") && line.contains(&format!("..{oid}")))
        {
            return Ok(None);
        }
        Some(data)
    };
    Ok(compare(before.as_deref(), after.as_deref()))
}
