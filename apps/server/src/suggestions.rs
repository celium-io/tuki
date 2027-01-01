//! Keep the agent's ordered blocks while the composer displays editable text
//! and attachments. Only the server can associate a layout with a draft.
use agent_client_protocol::v1::schema::{
    ContentBlock as Block, EmbeddedResourceResource as Resource,
};
use base64::prelude::{BASE64_STANDARD, Engine as _};
use serde_json::Value;
use tuki_protocol::PromptImage;

// The composer supports a smaller set of file types than ACP. Keep the
// original MIME in the layout, and offer a sendable file even after an edit.
fn editable_file(block: &Block) -> Option<PromptImage> {
    use crate::session::AttachmentKind as Kind;
    let mut file = crate::updates::media(block)?;
    let kind = match block {
        Block::Image(_) => Kind::Image,
        Block::Audio(_) => Kind::Audio,
        Block::Resource(r) if matches!(r.resource, Resource::TextResourceContents(_)) => Kind::Text,
        Block::Resource(_) => Kind::Blob,
        _ => return None,
    };
    if Kind::for_mime(&file.mime_type) != Some(kind) {
        file.mime_type = if kind == Kind::Text {
            "text/plain"
        } else {
            "application/octet-stream"
        }
        .into();
    }
    Some(file)
}

fn body(block: &mut Block) -> Option<(&mut String, bool)> {
    match block {
        Block::Image(i) => Some((&mut i.data, false)),
        Block::Audio(a) => Some((&mut a.data, false)),
        Block::Resource(r) => match &mut r.resource {
            Resource::BlobResourceContents(b) => Some((&mut b.blob, false)),
            Resource::TextResourceContents(t) => Some((&mut t.text, true)),
            _ => None,
        },
        _ => None,
    }
}

pub(crate) fn split(blocks: Vec<Block>) -> Option<(String, Vec<PromptImage>, Vec<Value>)> {
    let mut text = vec![];
    let mut images = vec![];
    let mut layout = vec![];
    for mut block in blocks {
        if let Some(file) = editable_file(&block) {
            body(&mut block)?.0.clear();
            images.push(file);
        } else if matches!(block, Block::Text(_) | Block::ResourceLink(_)) {
            text.push(crate::updates::plain(block.clone()));
        } else {
            continue;
        }
        layout.push(serde_json::to_value(block).ok()?);
    }
    let text = text.join("\n");
    (!text.trim().is_empty() || !images.is_empty()).then_some((text, images, layout))
}

// Check the projection again when reading a saved queue or retry. Never send
// hidden text from a mismatched layout.
pub(crate) fn restore(
    text: &str,
    images: Vec<PromptImage>,
    layout: Vec<Value>,
) -> Result<Vec<Block>, &'static str> {
    const INVALID: &str = "Suggested content changed. Review and edit the message before sending.";
    let mut files = images.into_iter();
    let mut preview = vec![];
    let mut blocks = Vec::with_capacity(layout.len());
    for value in layout {
        let mut block: Block = serde_json::from_value(value).map_err(|_| INVALID)?;
        if let Some((data, is_text)) = body(&mut block) {
            let file = files.next().ok_or(INVALID)?;
            let bytes = BASE64_STANDARD.decode(&file.data).map_err(|_| INVALID)?;
            *data = if is_text {
                String::from_utf8(bytes).map_err(|_| INVALID)?
            } else {
                file.data
            };
            if editable_file(&block).is_none_or(|m| m.mime_type != file.mime_type) {
                return Err(INVALID);
            }
        } else if matches!(block, Block::Text(_) | Block::ResourceLink(_)) {
            preview.push(crate::updates::plain(block.clone()));
        } else {
            return Err(INVALID);
        }
        blocks.push(block);
    }
    if files.next().is_some() || preview.join("\n").trim() != text.trim() || blocks.is_empty() {
        return Err(INVALID);
    }
    Ok(blocks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn every_suggested_media_type_has_an_editable_projection() {
        let input = json!([
            {"type":"image","mimeType":"image/avif","data":"AQ=="},
            {"type":"audio","mimeType":"audio/flac","data":"Ag=="},
            {"type":"resource","resource":{"uri":"ref://text","text":"value","mimeType":"text/csv"}},
            {"type":"resource","resource":{"uri":"ref://markup","text":"<p>Note</p>","mimeType":"text/html"}},
            {"type":"resource","resource":{"uri":"ref://clip","blob":"BA==","mimeType":"video/mp4"}},
            {"type":"resource","resource":{"uri":"ref://demo","blob":"BQ==","mimeType":"video/webm"}},
            {"type":"resource","resource":{"uri":"ref://binary","blob":"Aw==","mimeType":"text/plain"}}
        ]);
        let (text, files, layout) = split(serde_json::from_value(input.clone()).unwrap()).unwrap();
        assert_eq!(
            files
                .iter()
                .map(|f| f.mime_type.as_str())
                .collect::<Vec<_>>(),
            [
                "application/octet-stream",
                "application/octet-stream",
                "text/csv",
                "text/plain",
                "video/mp4",
                "video/webm",
                "application/octet-stream"
            ]
        );
        assert!(!json!(layout).to_string().contains("AQ=="));
        assert_eq!(json!(restore(&text, files, layout).unwrap()), input);
    }

    #[test]
    fn a_stale_layout_cannot_supply_hidden_content_or_misidentify_files() {
        let layout = vec![
            json!({"type":"text","text":"Review"}),
            json!({"type":"image","mimeType":"image/png","data":""}),
        ];
        let file = PromptImage {
            stored: None,
            name: None,
            mime_type: "image/png".into(),
            data: "AQ==".into(),
        };
        assert!(restore("Edited", vec![file.clone()], layout.clone()).is_err());
        assert!(restore("Review", vec![], layout.clone()).is_err());
        assert!(restore("Review", vec![file.clone(), file.clone()], layout.clone()).is_err());
        assert!(
            restore(
                "Review",
                vec![PromptImage {
                    mime_type: "audio/wav".into(),
                    ..file
                }],
                layout
            )
            .is_err()
        );
    }
}
