//! Convert only explicit, advertised references into skill blocks.
use super::{Error, HashSet, convert, stable, v};

pub(super) fn prompt(
    blocks: Vec<stable::ContentBlock>,
    skills: &HashSet<String>,
    inline: bool,
) -> Result<Vec<v::ContentBlock>, Error> {
    let mut result = Vec::with_capacity(blocks.len());
    for block in blocks {
        let block: v::ContentBlock = convert(block)?;
        let v::ContentBlock::Text(text) = &block else {
            result.push(block);
            continue;
        };
        if skills.is_empty() || (!inline && !result.is_empty()) {
            result.push(block);
            continue;
        }
        let mut start = 0;
        let mut end = 0;
        for token in text.text.split_inclusive(char::is_whitespace) {
            let offset = end;
            end += token.len();
            let word = token.trim_end();
            if word.is_empty() {
                continue;
            }
            if let Some(name) = word
                .strip_prefix(['/', '$'])
                .filter(|name| skills.contains(*name))
            {
                if inline && start < offset {
                    result.push(v::ContentBlock::Text(v::TextContent::new(
                        &text.text[start..offset],
                    )));
                }
                result.push(v::ContentBlock::Skill(v::SkillReference::new(
                    name.to_owned(),
                )));
                start = offset + word.len();
            }
            if !inline {
                break;
            }
        }
        if start == 0 {
            result.push(block);
        } else {
            let rest = &text.text[start..];
            let rest = if inline { rest } else { rest.trim_start() };
            if !rest.is_empty() {
                result.push(v::ContentBlock::Text(v::TextContent::new(rest)));
            }
        }
    }
    Ok(result)
}
