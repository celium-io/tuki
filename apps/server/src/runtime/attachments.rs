//! The viewer owns incomplete files. The conversation owns committed files.
//! Never use a supplied filename or thread identifier as a path component.
use super::{HashMap, Result, Thread};
use base64::prelude::*;
use sha2::{Digest, Sha256};
use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncWriteExt},
};
use tuki_protocol::{PromptImage, StoredFile};

const MIB: u32 = 1 << 20;
const INVALID: &str = "This upload expired or changed. Choose the file again.";
static ALLOCATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static CONVERT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn root() -> Result<PathBuf> {
    Ok(std::path::absolute(
        crate::paths::get()
            .data
            .as_ref()
            .ok_or("No profile directory.")?,
    )?
    .join("attachments"))
}

fn directory(thread: &str) -> Result<PathBuf> {
    Ok(root()?.join(BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(thread.as_bytes()))))
}

async fn check_dir(path: &Path, create: bool) -> Result<()> {
    if create {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(false);
        #[cfg(unix)]
        builder.mode(0o700);
        if let Err(e) = builder.create(path).await
            && e.kind() != ErrorKind::AlreadyExists
        {
            return Err(e.into());
        }
    }
    let meta = fs::symlink_metadata(path).await?;
    if !meta.is_dir() || meta.is_symlink() {
        return Err(INVALID.into());
    }
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 {
        return Err(INVALID.into());
    }
    Ok(())
}

fn extension(name: &str) -> &str {
    name.rsplit_once('.')
        .map(|(_, ext)| ext)
        .filter(|ext| {
            !ext.is_empty() && ext.len() <= 16 && ext.bytes().all(|c| c.is_ascii_alphanumeric())
        })
        .unwrap_or("bin")
}

pub(super) fn file_path(thread: &str, image: &PromptImage) -> Result<PathBuf> {
    let file = image.stored.as_ref().ok_or(INVALID)?;
    let id = uuid::Uuid::parse_str(&file.id)?;
    let ext = extension(image.name.as_deref().ok_or(INVALID)?);
    Ok(directory(thread)?.join(format!("{id}.{ext}")))
}

async fn regular_file(thread: &str, image: &PromptImage) -> Result<(PathBuf, u64)> {
    let path = file_path(thread, image)?;
    check_dir(&root()?, false).await?;
    check_dir(&directory(thread)?, false).await?;
    let meta = fs::symlink_metadata(&path).await?;
    if !meta.is_file() || meta.is_symlink() {
        return Err(INVALID.into());
    }
    Ok((path, meta.len()))
}

async fn existing(thread: &str, image: &PromptImage) -> Result<PathBuf> {
    let (path, len) = regular_file(thread, image).await?;
    if len != u64::from(image.stored.as_ref().ok_or(INVALID)?.size) {
        return Err(INVALID.into());
    }
    Ok(path)
}

pub(super) async fn check_stored(thread: &str, images: &[PromptImage]) -> Result<()> {
    for image in images.iter().filter(|image| image.stored.is_some()) {
        existing(thread, image).await?;
    }
    Ok(())
}

pub(super) async fn resolve(thread: &str, images: &mut [PromptImage]) -> Result<()> {
    let mut budget =
        (12 * MIB as usize).saturating_sub(images.iter().map(|i| i.data.len()).sum::<usize>());
    for image in images.iter_mut().filter(|i| i.stored.is_some()) {
        let path = existing(thread, image).await?;
        if image.mime_type == "image/jpeg"
            && let Some(stored) = &image.stored
            && (stored.size as usize).div_ceil(3) * 4 <= budget
        {
            image.data = BASE64_STANDARD.encode(fs::read(&path).await?);
            budget -= image.data.len();
            image.stored = None;
            continue;
        }
        image.data = format!(
            "\nAttached file {}: {}\n",
            serde_json::to_string(&image.name)?,
            path.display()
        );
    }
    Ok(())
}

pub(super) async fn share(
    source: &str,
    target: &str,
    images: &mut [PromptImage],
) -> Result<Claims> {
    let mut copies = Claims(vec![]);
    for image in images.iter_mut().filter(|i| i.stored.is_some()) {
        let original = existing(source, image).await?;
        let file = image.stored.as_mut().ok_or(INVALID)?;
        file.id = uuid::Uuid::new_v4().to_string();
        let size = file.size;
        let path = staging_path(target, image)?;
        let _guard = ALLOCATE.lock().await;
        reserve(target, size).await?;
        let mut input = fs::File::open(original).await?.take(u64::from(size) + 1);
        let mut output = private_file(&path).await?;
        copies.0.push(Pending {
            thread: target.to_owned(),
            request: None,
            name: String::new(),
            size,
            offset: size,
            file: None,
            path,
            image: image.clone(),
            complete: true,
            committed: false,
        });
        output.set_len(u64::from(size)).await?;
        drop(_guard);
        if tokio::io::copy(&mut input, &mut output).await? != u64::from(size) {
            return Err(INVALID.into());
        }
        output.sync_all().await?;
    }
    copies.promote().await?;
    Ok(copies)
}

async fn private_file(path: &Path) -> Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    options.mode(0o600);
    Ok(options.write(true).create_new(true).open(path).await?)
}

fn staging_path(thread: &str, image: &PromptImage) -> Result<PathBuf> {
    let file = image.stored.as_ref().ok_or(INVALID)?;
    Ok(directory(thread)?.join(format!(".upload-{}", uuid::Uuid::parse_str(&file.id)?)))
}

// Startup owns the profile lock and has loaded every thread. Recover both
// abandoned reservations and deletions interrupted after the SQLite commit.
pub(super) async fn recover(data: &mut super::Data) -> Result<()> {
    let base = root()?;
    if !fs::try_exists(&base).await? {
        return Ok(());
    }
    check_dir(&base, false).await?;
    let live = data
        .threads
        .iter()
        .map(|(id, thread)| Ok((directory(id)?, &thread.outbox.discarded_uploads)))
        .collect::<Result<HashMap<_, _>>>()?;
    let mut dirs = fs::read_dir(&base).await?;
    while let Some(dir) = dirs.next_entry().await? {
        let path = dir.path();
        if !BASE64_URL_SAFE_NO_PAD
            .decode(dir.file_name().to_string_lossy().as_bytes())
            .is_ok_and(|id| id.len() == 32)
            || check_dir(&path, false).await.is_err()
        {
            continue;
        }
        let Some(discarded) = live.get(&path) else {
            fs::remove_dir_all(&path).await?;
            continue;
        };
        let mut files = fs::read_dir(&path).await?;
        while let Some(file) = files.next_entry().await? {
            // Only the UUIDs saved by discard are eligible. Question uploads
            // and other thread files need not appear in the current draft.
            if file
                .path()
                .file_stem()
                .and_then(|s| s.to_str())
                .is_some_and(|id| discarded.contains(id) && uuid::Uuid::parse_str(id).is_ok())
                || file
                    .file_name()
                    .to_string_lossy()
                    .strip_prefix(".upload-")
                    .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
            {
                fs::remove_file(file.path()).await?;
            }
        }
    }
    for thread in data.threads.values_mut() {
        thread.outbox.discarded_uploads.clear();
    }
    Ok(())
}

pub(super) async fn discard(thread: &str, image: &PromptImage) -> bool {
    let Ok((path, _)) = regular_file(thread, image).await else {
        return false;
    };
    if fs::remove_file(path).await.is_err() {
        tracing::warn!("Could not remove draft attachment");
        return false;
    }
    true
}

pub(super) async fn delete(thread: &str) {
    if let Ok(path) = directory(thread)
        && let Some(base) = path.parent()
        && check_dir(base, false).await.is_ok()
        && check_dir(&path, false).await.is_ok()
        && fs::remove_dir_all(path).await.is_err()
    {
        tracing::warn!("Could not remove conversation attachments");
    }
}

// Reserve the entire length before accepting the first byte. Include concurrent
// uploads in the quota even when the sender disconnects halfway through.
async fn reserve(thread: &str, size: u32) -> Result<()> {
    let base = root()?;
    check_dir(&base, true).await?;
    check_dir(&directory(thread)?, true).await?;
    let limit = std::env::var("TUKI_ATTACHMENT_QUOTA_MIB")
        .ok()
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(4096);
    let mut used = u64::from(size);
    let mut directories = fs::read_dir(base).await?;
    while let Some(item) = directories.next_entry().await? {
        if check_dir(&item.path(), false).await.is_err() {
            continue;
        }
        let mut files = fs::read_dir(item.path()).await?;
        while let Some(file) = files.next_entry().await? {
            if let Ok(meta) = fs::symlink_metadata(file.path()).await
                && meta.is_file()
            {
                used = used.saturating_add(meta.len());
            }
        }
    }
    if used > u64::from(limit) * u64::from(MIB) {
        return Err("The host attachment storage limit was reached.".into());
    }
    Ok(())
}

struct Pending {
    thread: String,
    request: Option<String>,
    name: String,
    size: u32,
    offset: u32,
    file: Option<fs::File>,
    path: PathBuf,
    image: PromptImage,
    complete: bool,
    committed: bool,
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.file.take();
        if !self.committed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

#[derive(Default)]
pub(super) struct Uploads(HashMap<String, Pending>);

impl Uploads {
    pub(super) fn retain_live(&mut self, threads: &HashMap<String, Thread>) {
        self.0
            .retain(|_, pending| threads.contains_key(&pending.thread));
    }

    pub(super) fn cancel(&mut self, key: &str) {
        self.0.remove(key);
    }

    pub(super) async fn append(
        &mut self,
        thread: &str,
        request: Option<String>,
        upload: StoredFile,
        name: String,
        offset: u32,
        data: String,
    ) -> Result<()> {
        if data.len() > 4 * (MIB as usize).div_ceil(3)
            || upload.size > 512 * MIB
            || uuid::Uuid::parse_str(&upload.id).is_err()
        {
            return Err("Choose a file of up to 512 MiB.".into());
        }
        let bytes = BASE64_STANDARD.decode(data).map_err(|_| INVALID)?;
        let end = offset.checked_add(bytes.len() as u32).ok_or(INVALID)?;
        if bytes.len() > MIB as usize || end > upload.size || (bytes.is_empty() && upload.size != 0)
        {
            return Err(INVALID.into());
        }
        let key = upload.id;
        if offset == 0 {
            if self.0.contains_key(&key) || self.0.len() >= 8 {
                return Err(INVALID.into());
            }
            let image = PromptImage {
                mime_type: match extension(&name).to_ascii_lowercase().as_str() {
                    "txt" => "text/plain",
                    "md" => "text/markdown",
                    "json" => "application/json",
                    "pdf" => "application/pdf",
                    "zip" => "application/zip",
                    "csv" => "text/csv",
                    _ => "application/octet-stream",
                }
                .into(),
                name: Some(name.clone()),
                data: String::new(),
                stored: Some(StoredFile {
                    id: uuid::Uuid::new_v4().to_string(),
                    size: upload.size,
                }),
            };
            Thread::check_attachment_name(&image)?;
            let path = staging_path(thread, &image)?;
            let _guard = ALLOCATE.lock().await;
            reserve(thread, upload.size).await?;
            let file = private_file(&path).await?;
            let pending = Pending {
                thread: thread.to_owned(),
                request: request.clone(),
                name: name.clone(),
                size: upload.size,
                offset: 0,
                path,
                file: Some(file),
                image,
                complete: false,
                committed: false,
            };
            pending
                .file
                .as_ref()
                .ok_or(INVALID)?
                .set_len(u64::from(upload.size))
                .await?;
            self.0.insert(key.clone(), pending);
        }
        let item = self.0.get_mut(&key).ok_or(INVALID)?;
        if item.thread != thread
            || item.request != request
            || item.name != name
            || item.offset != offset
            || item.size != upload.size
        {
            return Err(INVALID.into());
        }
        let file = item.file.as_mut().ok_or(INVALID)?;
        file.write_all(&bytes).await?;
        item.offset = end;
        if end == item.size {
            file.sync_all().await?;
            item.file = None;
            if matches!(
                extension(&name).to_ascii_lowercase().as_str(),
                "heic" | "heif"
            ) {
                item.convert().await?;
            }
            item.complete = true;
        }
        Ok(())
    }

    // Consume one-use upload handles. Dropping the returned guard rolls back on
    // stale selection, rejected answer, duplicate handle or failed draft save.
    pub(super) async fn claim<'a>(
        &mut self,
        thread: &str,
        request: Option<&str>,
        images: impl IntoIterator<Item = &'a mut PromptImage>,
    ) -> Result<Claims> {
        let mut claims = Claims(vec![]);
        for image in images {
            let Some(file) = &image.stored else {
                if request.is_some() {
                    return Err(INVALID.into());
                }
                continue;
            };
            let item = self.0.remove(&file.id).ok_or(INVALID)?;
            if item.thread != thread
                || item.request.as_deref() != request
                || item.offset != item.size
                || item.file.is_some()
                || file.size != item.size
                || image.name.as_ref() != Some(&item.name)
                || !image.data.is_empty()
                || !item.complete
            {
                return Err(INVALID.into());
            }
            *image = item.image.clone();
            claims.0.push(item);
        }
        claims.promote().await?;
        Ok(claims)
    }
}

pub(super) struct Claims(Vec<Pending>);
impl Claims {
    async fn promote(&mut self) -> Result<()> {
        for item in &mut self.0 {
            let path = file_path(&item.thread, &item.image)?;
            check_dir(&root()?, false).await?;
            check_dir(&directory(&item.thread)?, false).await?;
            if !fs::symlink_metadata(&item.path).await?.is_file() {
                return Err(INVALID.into());
            }
            fs::rename(&item.path, &path).await?;
            item.path = path;
        }
        Ok(())
    }
    pub(super) fn commit(mut self) {
        for item in &mut self.0 {
            item.committed = true;
        }
    }
}

impl Pending {
    async fn convert(&mut self) -> Result<()> {
        if self.size > 32 * MIB {
            return Err("Choose a HEIC photo up to 32 MiB.".into());
        }
        let _guard = CONVERT.lock().await;
        let input = fs::read(&self.path).await?;
        let jpg = tokio::task::spawn_blocking(move || convert_heic(&input)).await??;
        let len = u32::try_from(jpg.len())?;
        let _allocation = ALLOCATE.lock().await;
        if len > self.size {
            reserve(&self.thread, len - self.size).await?;
        }
        fs::write(&self.path, &jpg).await?;
        self.image.name = Some(format!(
            "{}.jpg",
            self.name.rsplit_once('.').ok_or(INVALID)?.0
        ));
        self.image.stored.as_mut().ok_or(INVALID)?.size = len;
        self.image.mime_type = "image/jpeg".into();
        Ok(())
    }
}

// Only the negotiated agent knows which media kinds it accepts. A stable path
// also keeps an explicit retry's prompt identical across session restarts.
pub(crate) async fn media_paths(
    thread: &str,
    blocks: &mut [agent_client_protocol::v1::schema::ContentBlock],
    images: bool,
    audio: bool,
    resources: bool,
) {
    use agent_client_protocol::v1::schema::{ContentBlock, EmbeddedResourceResource, TextContent};
    for block in blocks {
        let (data, mime) = match block {
            ContentBlock::Image(image) if !images => (&image.data, &image.mime_type),
            ContentBlock::Audio(clip) if !audio => (&clip.data, &clip.mime_type),
            ContentBlock::Resource(resource) if !resources => {
                let EmbeddedResourceResource::BlobResourceContents(blob) = &resource.resource
                else {
                    continue;
                };
                let Some(mime) = &blob.mime_type else {
                    continue;
                };
                if !matches!(mime.as_str(), "video/mp4" | "video/webm") {
                    continue;
                }
                (&blob.blob, mime)
            }
            _ => continue,
        };
        if let Ok(path) = save_media(thread, mime, data).await {
            *block = ContentBlock::Text(TextContent::new(format!(
                "\nAttached file: {}\n",
                path.display()
            )));
        }
    }
}

async fn save_media(thread: &str, mime: &str, data: &str) -> Result<PathBuf> {
    let ext = match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "audio/mpeg" => "mp3",
        "audio/wav" => "wav",
        "audio/ogg" => "ogg",
        "audio/webm" | "video/webm" => "webm",
        "video/mp4" => "mp4",
        "audio/mp4" => "m4a",
        _ => return Err(INVALID.into()),
    };
    let bytes = BASE64_STANDARD.decode(data)?;
    let hash = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(&bytes));
    let path = directory(thread)?.join(format!("{hash}.{ext}"));
    let _allocate = ALLOCATE.lock().await;
    check_dir(&root()?, true).await?;
    check_dir(&directory(thread)?, true).await?;
    if fs::try_exists(&path).await? {
        if !fs::symlink_metadata(&path).await?.is_file() || fs::read(&path).await? != bytes {
            return Err(INVALID.into());
        }
        return Ok(path);
    }
    reserve(thread, bytes.len().try_into()?).await?;
    let mut file = private_file(&path).await?;
    file.write_all(&bytes).await?;
    file.sync_all().await?;
    Ok(path)
}

fn convert_heic(input: &[u8]) -> Result<Vec<u8>> {
    let options = heic_rs::DecodeOptions {
        max_pixels: Some(50_000_000),
        ..Default::default()
    };
    let image = heic_rs::decode(input, &options).map_err(|_| "Cannot decode this HEIC photo.")?;
    let mut data = Vec::new();
    jpeg_encoder::Encoder::new(&mut data, 88).encode(
        &image.data,
        image.width.try_into()?,
        image.height.try_into()?,
        jpeg_encoder::ColorType::Rgb,
    )?;
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn converts_a_real_heic_and_rejects_a_false_extension() -> Result<()> {
        let pixels = heic_rs::Image::zeroed(32, 16, heic_rs::PixelLayout::Rgb8, 512)?;
        let heic = heic_rs::encode(&pixels, &heic_rs::EncodeOptions::lossless())?;
        let jpeg = convert_heic(&heic)?;
        assert!(jpeg.starts_with(&[0xff, 0xd8, 0xff]));
        assert!(jpeg.ends_with(&[0xff, 0xd9]));
        assert!(
            jpeg.windows(9)
                .any(|w| w == [0xff, 0xc0, 0, 17, 8, 0, 16, 0, 32])
        );
        assert!(convert_heic(&jpeg).is_err());
        Ok(())
    }
}
