use super::{File, Path, Read, Result, WorkspacePage, project_context, source, stamp};
use quick_xml::{Reader, events::Event};
use zip::ZipArchive;

const UNSAFE: &str = "Unsafe path in this archive. No files were extracted.";
const LARGE: &str = "This archive exceeds the preview limits.";
const LOCKED: &str = "Password-protected files cannot be previewed.";
const INVALID: &str = "This file is damaged or uses an unsupported document format.";
type Rows = Vec<Vec<String>>;

fn safe(name: &str) -> bool {
    !name.contains(['\\', ':'])
        && !name.chars().any(char::is_control)
        && name
            .strip_suffix('/')
            .unwrap_or(name)
            .split('/')
            .all(|part| !matches!(part, "" | "." | ".."))
}

fn index(zip: &ZipArchive<File>) -> Result<Vec<(String, u32)>> {
    if zip.len() > 10000 {
        return Err(LARGE.into());
    }
    let mut bytes = 0u64;
    let mut names = 0usize;
    let mut entries = Vec::new();
    for i in 0..zip.len() {
        let item = zip.by_index_data(i).map_err(|_| INVALID)?;
        let name = item.name().map_err(|_| INVALID)?;
        if item.encrypted() {
            return Err(LOCKED.into());
        }
        if !safe(&name) || item.is_symlink() || item.enclosed_name().is_none() {
            return Err(UNSAFE.into());
        }
        bytes = bytes.saturating_add(item.size());
        names += name.len();
        if names > 512 * 1024 || bytes > 128 * 1024 * 1024 {
            return Err(LARGE.into());
        }
        entries.push((name.into_owned(), item.size() as u32));
    }
    Ok(entries)
}

fn xml(zip: &mut ZipArchive<File>, i: usize, budget: &mut u64) -> Result<String> {
    let mut part = zip.by_index(i).map_err(|_| INVALID)?;
    let mut data = String::new();
    let limit = (*budget).min(4 * 1024 * 1024);
    if part.size() > limit {
        return Err(LARGE.into());
    }
    let size = (&mut part)
        .take(limit + 1)
        .read_to_string(&mut data)
        .map_err(|_| INVALID)?;
    if size as u64 > limit {
        return Err(LARGE.into());
    }
    *budget -= size as u64;
    Ok(data)
}

fn attribute(e: &quick_xml::events::BytesStart<'_>, key: &str) -> Result<String> {
    for attr in e.attributes() {
        let attr = attr.map_err(|_| INVALID)?;
        if attr.key.as_ref() == key {
            return Ok(attr
                .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                .map_err(|_| INVALID)?
                .into_owned());
        }
    }
    Ok(String::new())
}

// Read text and cached values only. Never follow package relationships or evaluate a formula.
fn rows(xml: &str, shared: &[Vec<String>], budget: &mut usize) -> Result<Rows> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut depth = 0usize;
    let mut rows = Rows::new();
    let mut row = Vec::<String>::new();
    let mut value = String::new();
    let mut capture = false;
    let mut in_cell = false;
    let mut in_string = false;
    let mut lookup = false;
    let mut col = 0;
    let mut cells = 0;
    loop {
        match reader.read_event().map_err(|_| INVALID)? {
            Event::Eof if depth == 0 => break,
            Event::Eof | Event::DocType(_) => return Err(INVALID.into()),
            Event::Start(e) => {
                depth += 1;
                if depth > 128 {
                    return Err(LARGE.into());
                }
                match e.local_name().as_ref() {
                    "t" | "v" => capture = true,
                    "si" => in_string = true,
                    "row" => {
                        let number = attribute(&e, "r")?;
                        if !number.is_empty() {
                            let n = number.parse::<usize>().map_err(|_| INVALID)?;
                            if n > 50000 {
                                return Err(LARGE.into());
                            }
                            if n <= rows.len() {
                                return Err(INVALID.into());
                            }
                            rows.resize_with(n - 1, Vec::new);
                        }
                    }
                    "c" | "tc" => {
                        in_cell = true;
                        lookup = attribute(&e, "t")? == "s";
                        col = 0usize;
                        for b in attribute(&e, "r")?
                            .bytes()
                            .take_while(u8::is_ascii_uppercase)
                        {
                            col = col * 26 + usize::from(b - b'A' + 1);
                            if col > 512 {
                                return Err(LARGE.into());
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::Text(t) if capture => value.push_str(t.as_ref()),
            Event::GeneralRef(t) if capture => {
                if let Some(c) = t.resolve_char_ref().map_err(|_| INVALID)? {
                    value.push(c)
                } else {
                    value.push_str(
                        quick_xml::escape::resolve_predefined_entity(t.as_ref()).ok_or(INVALID)?,
                    )
                }
            }
            Event::End(e) => {
                depth = depth.checked_sub(1).ok_or(INVALID)?;
                match e.local_name().as_ref() {
                    "t" | "v" => capture = false,
                    "p" if in_cell => value.push('\n'),
                    "c" | "tc" => {
                        in_cell = false;
                        if lookup {
                            let index = value.trim().parse::<usize>().map_err(|_| INVALID)?;
                            value = shared
                                .get(index)
                                .and_then(|s| s.first())
                                .ok_or(INVALID)?
                                .clone();
                        }
                        if col > row.len() + 1 {
                            row.resize(col - 1, String::new())
                        }
                        if row.len() >= 512 {
                            return Err(LARGE.into());
                        }
                        *budget = budget.checked_sub(value.len()).ok_or(LARGE)?;
                        row.push(std::mem::take(&mut value));
                    }
                    "p" if !in_string => {
                        *budget = budget.checked_sub(value.len()).ok_or(LARGE)?;
                        rows.push(vec![std::mem::take(&mut value)]);
                    }
                    "si" => {
                        in_string = false;
                        rows.push(vec![std::mem::take(&mut value)]);
                    }
                    "tr" | "row" => {
                        cells += row.len();
                        if cells > 100000 {
                            return Err(LARGE.into());
                        }
                        rows.push(std::mem::take(&mut row));
                    }
                    _ => {}
                }
                if rows.len() > 50000 {
                    return Err(LARGE.into());
                }
            }
            _ => {}
        }
    }
    Ok(rows)
}

pub(in crate::runtime::workspace) fn archive(root: &Path, path: &str) -> Result<WorkspacePage> {
    let (location, path) = source(root, path)?;
    let mut file = project_context::regular(&location)?.ok_or(INVALID)?;
    let (_, version) = stamp(&file, &location)?;
    let mut signature = [0; 8];
    file.read_exact(&mut signature).map_err(|_| INVALID)?;
    if signature.starts_with(&[0xd0, 0xcf, 0x11, 0xe0]) {
        return Err("Encrypted or legacy Office files cannot be previewed.".into());
    }
    let mut zip = ZipArchive::new(file).map_err(|_| INVALID)?;
    let entries = index(&zip)?;
    let mut sections = Vec::new();
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    if ext != "zip" {
        let mut budget = 12 * 1024 * 1024;
        let mut text = 1024 * 1024;
        let mut parts = Vec::new();
        let mut shared = vec![];
        let (prefix, label) = match ext.as_str() {
            "docx" => ("word/document", "Document"),
            "xlsx" => ("xl/worksheets/sheet", "Sheet"),
            "pptx" => ("ppt/slides/slide", "Slide"),
            _ => return Err(INVALID.into()),
        };
        for (i, (name, _)) in entries.iter().enumerate() {
            if ext == "xlsx" && name == "xl/sharedStrings.xml" {
                shared = rows(&xml(&mut zip, i, &mut budget)?, &[], &mut text)?;
            }
            if let Some(number) = name
                .strip_prefix(prefix)
                .and_then(|tail| tail.strip_suffix(".xml"))
            {
                if ext == "docx" && number.is_empty() {
                    parts.push((1, i))
                } else if let Ok(n) = number.parse::<u32>() {
                    parts.push((n, i))
                }
            }
        }
        if parts.is_empty() {
            return Err(INVALID.into());
        }
        if parts.len() > 200 {
            return Err(LARGE.into());
        }
        parts.sort_unstable();
        let mut count = 0;
        for (number, i) in parts {
            let content = rows(&xml(&mut zip, i, &mut budget)?, &shared, &mut text)?;
            count += content.iter().map(|r| r.len().max(1)).sum::<usize>();
            if count > 100000 {
                return Err(LARGE.into());
            }
            sections.push((format!("{label} {number}"), content));
        }
    }
    if stamp(&zip.into_inner(), &location)?.1 != version {
        return Err(super::CHANGED.into());
    }
    Ok(WorkspacePage::Archive {
        path,
        version,
        entries: if sections.is_empty() { entries } else { vec![] },
        sections,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opens_real_packages_and_refuses_traversal_before_listing() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(super::super::super::uuid());
        std::fs::create_dir(&dir).unwrap();
        let root = dir.canonicalize().unwrap();
        for (path, member, body) in [
            ("outside.zip", "../outside", "blocked"),
            ("locked.zip", "notes.txt", "private"),
            ("inside.zip", "folder/readme.txt", "inside"),
            (
                "draft.docx",
                "word/document.xml",
                "<document><p><t>Title</t></p></document>",
            ),
            (
                "slides.pptx",
                "ppt/slides/slide1.xml",
                "<p><t>Title</t></p>",
            ),
            (
                "table.xlsx",
                "xl/worksheets/sheet1.xml",
                "<row><c><v>Title</v></c></row>",
            ),
        ] {
            let file = root.join(path);
            let mut zip = zip::ZipWriter::new(File::create(&file).unwrap());
            zip.start_file(member, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(body.as_bytes()).unwrap();
            drop(zip.finish().unwrap());
            if path == "locked.zip" {
                let mut data = std::fs::read(&file).unwrap();
                let central = data
                    .windows(4)
                    .position(|bytes| bytes == b"PK\x01\x02")
                    .unwrap();
                data[6] |= 1;
                data[central + 8] |= 1;
                std::fs::write(&file, data).unwrap();
                assert_eq!(archive(&root, path).unwrap_err().to_string(), LOCKED);
                std::fs::remove_file(file).unwrap();
                continue;
            }
            let result = archive(&root, path);
            if path == "outside.zip" {
                assert_eq!(result.unwrap_err().to_string(), UNSAFE);
            } else if let Ok(WorkspacePage::Archive {
                entries, sections, ..
            }) = result
            {
                if path == "inside.zip" {
                    assert_eq!(entries, [(member.to_owned(), 6)]);
                } else {
                    assert_eq!(sections[0].1, [["Title"]]);
                }
            } else {
                panic!("Missing preview for {path}")
            }
            std::fs::remove_file(file).unwrap();
        }
        std::fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn no_member_can_escape_on_another_platform() {
        for path in [
            "../out",
            "/etc",
            "a/../ok",
            "a\\..\\out",
            "C:/path",
            "//network",
            "a//b",
        ] {
            assert!(!safe(path))
        }
        assert!(safe("trail/docs/"));
    }
    #[test]
    fn reads_cached_values_and_rejects_entities() {
        let xml = r#"<sheetData><row><c r="B1" t="s"><v>0</v></c><c r="C1"><f>1+1</f><v>2</v></c></row></sheetData>"#;
        assert_eq!(
            rows(xml, &[vec!["North".into()]], &mut 100).unwrap(),
            [["", "North", "2"]]
        );
        let sparse = rows(
            r#"<row r="40"><c r="B40"><v>7</v></c></row>"#,
            &[],
            &mut 100,
        )
        .unwrap();
        assert_eq!(sparse[39], ["", "7"]);
        assert!(rows(r#"<row r="99999999"/>"#, &[], &mut 100).is_err());
        assert!(rows("<!DOCTYPE a><a/>", &[], &mut 100).is_err());
        assert_eq!(
            rows("<p><t>Sun &amp; sky</t></p>", &[], &mut 100).unwrap(),
            [["Sun & sky"]]
        );
    }
}
