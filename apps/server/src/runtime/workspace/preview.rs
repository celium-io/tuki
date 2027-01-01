mod archive;
use super::{Path, PathBuf, Result, WorkspacePage, checked, files, project_context};
pub(super) use archive::archive;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
};

const CHANGED: &str = "The file changed. Reopen it to continue.";
const LIMIT: u64 = 64 * 1024 * 1024;
const PART: usize = 256 * 1024;

fn source(root: &Path, path: &str) -> Result<(PathBuf, String)> {
    let relative = if Path::new(path).is_absolute() {
        // Check the lexical boundary before any filesystem access, including UNC paths.
        dunce::simplified(Path::new(path))
            .strip_prefix(dunce::simplified(root))
            .map_err(|_| "Choose a file inside the project.")?
            .to_str()
            .ok_or(CHANGED)?
            .replace(std::path::MAIN_SEPARATOR, "/")
    } else {
        path.to_owned()
    };
    let file = files::location(root, &relative)?;
    if checked(root, &relative)? != file {
        return Err("Choose an unlinked file.".into());
    }
    Ok((file, relative))
}

pub(super) fn locate(root: &Path, path: &str, local: bool) -> Result<WorkspacePage> {
    let (file, path) = if path.is_empty() {
        (root.to_owned(), String::new())
    } else {
        source(root, path)?
    };
    let directory = file.is_dir();
    if !directory && project_context::regular(&file)?.is_none() {
        return Err(CHANGED.into());
    }
    Ok(WorkspacePage::Location {
        path,
        directory,
        absolute: if local {
            dunce::simplified(&file).to_str().ok_or(CHANGED)?.to_owned()
        } else {
            String::new()
        },
    })
}

fn stamp(file: &File, path: &Path) -> Result<(u32, String)> {
    let meta = file.metadata()?;
    if meta.len() > LIMIT {
        return Err("Open files over 64 MiB in another app.".into());
    }
    let mut hash = Sha256::new()
        .chain_update(path.as_os_str().as_encoded_bytes())
        .chain_update(meta.len().to_le_bytes())
        .chain_update(
            meta.modified()?
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
                .to_le_bytes(),
        );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        hash.update(meta.dev().to_le_bytes());
        hash.update(meta.ino().to_le_bytes());
        hash.update(meta.ctime().to_le_bytes());
        hash.update(meta.ctime_nsec().to_le_bytes());
    }
    #[cfg(windows)]
    {
        let info = winapi_util::file::information(file)?;
        hash.update(info.volume_serial_number().to_le_bytes());
        hash.update(info.file_index().to_le_bytes());
    }
    Ok((meta.len() as u32, files::hex(hash)))
}

pub(super) fn part(
    root: &Path,
    path: &str,
    offset: u32,
    expected: Option<String>,
) -> Result<WorkspacePage> {
    let (location, path) = source(root, path)?;
    let mut file = project_context::regular(&location)?.ok_or(CHANGED)?;
    let (size, version) = stamp(&file, &location)?;
    if offset > size
        || (offset != 0 && expected.is_none())
        || expected.is_some_and(|v| v != version)
    {
        return Err(CHANGED.into());
    }
    let mut bytes = vec![0; PART.min((size - offset) as usize)];
    file.seek(SeekFrom::Start(offset.into()))?;
    file.read_exact(&mut bytes)?;
    if stamp(&file, &location)?.1 != version {
        return Err(CHANGED.into());
    }
    Ok(WorkspacePage::Part {
        path,
        offset,
        size,
        version,
        data: STANDARD.encode(bytes),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn part_is_bounded_and_cannot_continue_after_replacement() {
        let dir = std::env::temp_dir().join(super::super::uuid());
        std::fs::create_dir(&dir).unwrap();
        let root = dir.canonicalize().unwrap();
        let path = "a picture.png";
        let location = root.join(path);
        std::fs::write(&location, vec![7; PART + 1]).unwrap();
        let WorkspacePage::Part {
            data,
            version,
            size,
            ..
        } = part(&root, path, 0, None).unwrap()
        else {
            panic!()
        };
        assert_eq!(size as usize, PART + 1);
        assert_eq!(STANDARD.decode(data).unwrap(), vec![7; PART]);
        assert!(part(&root, path, PART as u32, None).is_err());
        let WorkspacePage::Part { data, .. } =
            part(&root, path, PART as u32, Some(version.clone())).unwrap()
        else {
            panic!()
        };
        assert_eq!(STANDARD.decode(data).unwrap(), [7]);
        std::fs::write(&location, vec![8; PART + 2]).unwrap();
        assert!(part(&root, path, PART as u32, Some(version)).is_err());
        assert!(part(&root, location.to_str().unwrap(), 0, None).is_ok());
        assert!(part(&root, "//remote/share/file.png", 0, None).is_err());
        assert!(part(&root, "../a picture.png", 0, None).is_err());
        assert!(part(&root, ".git/config", 0, None).is_err());
        std::fs::remove_file(location).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
