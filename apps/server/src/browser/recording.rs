//! Capture frames independently of the viewer screencast, including hidden Electron views.
//! Chromium compresses each frame. Only the animated WebP container is assembled here.
use super::*;
use tokio::io::AsyncWriteExt;
use tokio::sync::oneshot;
use tokio::time::Instant;

const MAX_BYTES: usize = 12 * 1024 * 1024;
const MAX_DURATION: Duration = Duration::from_secs(30);
const INTERVAL: Duration = Duration::from_millis(200);

pub(super) struct Recording {
    id: String,
    access: watch::Receiver<bool>,
    stop: oneshot::Sender<()>,
    task: tokio::task::JoinHandle<Result<Clip, String>>,
}

impl Recording {
    fn live(&self) -> bool {
        matches!(self.access.has_changed(), Ok(false))
    }
}

impl Browser {
    pub(super) async fn start_recording(
        &self,
        tab_id: &str,
        access: watch::Receiver<bool>,
    ) -> Result<Value, String> {
        self.ready(tab_id).await?;
        let mut clip = Clip::default();
        if !clip.push(&self.capture(tab_id, "webp").await?)? {
            return Err("The first frame exceeds the recording limit.".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let mut tabs = self.tabs();
        let tab = tabs
            .tabs
            .get_mut(tab_id)
            .ok_or("This tab has been closed.")?;
        if tab.recording.as_ref().is_some_and(Recording::live) {
            return Err("This tab already has a recording.".into());
        }
        let (stop, mut stopped) = oneshot::channel();
        let mut permission = access.clone();
        let browser = self.clone();
        let key = tab_id.to_owned();
        let task = tokio::spawn(async move {
            let deadline = Instant::now() + MAX_DURATION;
            while Instant::now() < deadline {
                let last = tokio::select! {
                    biased;
                    _ = permission.changed() => return Err("Recording permission expired.".into()),
                    signal = &mut stopped => {
                        signal.map_err(|_|"The recording was discarded.")?;
                        true
                    },
                    _ = tokio::time::sleep(INTERVAL) => false,
                };
                let image = browser.capture(&key, "webp").await?;
                if !clip.push(&image)? || last {
                    break;
                }
            }
            Ok(clip)
        });
        tab.recording = Some(Recording {
            id: id.clone(),
            access,
            stop,
            task,
        });
        Ok(json!({"recordingId":id}))
    }

    pub(super) async fn stop_recording(&self, tab_id: &str, id: &str) -> Result<Value, String> {
        let recording = {
            let mut tabs = self.tabs();
            let slot = &mut tabs
                .tabs
                .get_mut(tab_id)
                .ok_or("This tab has been closed.")?
                .recording;
            if !slot.as_ref().is_some_and(|r| r.id == id && r.live()) {
                return Err("This recording is no longer available.".into());
            }
            slot.take().expect("recording checked")
        };
        let _ = recording.stop.send(());
        let clip = recording.task.await.map_err(|_| "Recording failed.")??;
        if !matches!(recording.access.has_changed(), Ok(false)) {
            return Err("Recording permission expired.".into());
        }
        // Never overwrite an agent-supplied path, or write into the user's checkout.
        let path =
            std::env::temp_dir().join(format!("tuki-recording-{}.webp", uuid::Uuid::new_v4()));
        let frames = clip.frames;
        let bytes = clip.finish();
        let mut options = tokio::fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut file = options.open(&path).await.map_err(|e| e.to_string())?;
        if let Err(error) = async {
            file.write_all(&bytes).await?;
            file.flush().await
        }
        .await
        {
            drop(file);
            let _ = tokio::fs::remove_file(&path).await;
            return Err(error.to_string());
        }
        Ok(json!({"path":path,"frames":frames,"bytes":bytes.len(),"mimeType":"image/webp"}))
    }
}

#[derive(Default)]
struct Clip {
    data: Vec<u8>,
    frames: usize,
    width: u32,
    height: u32,
    last: Option<(Instant, usize)>,
}

/// WebP uses little-endian 24-bit dimensions and durations.
fn u24(n: u32) -> [u8; 3] {
    let [a, b, c, _] = n.to_le_bytes();
    [a, b, c]
}

impl Clip {
    fn push(&mut self, image: &str) -> Result<bool, String> {
        let frame = BASE64_STANDARD.decode(image).map_err(|e| e.to_string())?;
        if self.data.len() + frame.len() + 64 > MAX_BYTES {
            return Ok(false);
        }
        let payload = vp8_frame(&frame).ok_or("This browser did not provide a VP8 WebP frame.")?;
        let width = u32::from(u16::from_le_bytes([payload[14], payload[15]])) & 0x3fff;
        let height = u32::from(u16::from_le_bytes([payload[16], payload[17]])) & 0x3fff;
        if width == 0 || height == 0 {
            return Err("Invalid recording dimensions.".into());
        }
        self.width = self.width.max(width);
        self.height = self.height.max(height);
        if let Some((time, position)) = self.last {
            let ms = time.elapsed().as_millis().clamp(20, 60_000) as u32;
            self.data[position..position + 3].copy_from_slice(&u24(ms));
        }
        self.data.extend(b"ANMF");
        self.data.extend((16 + payload.len() as u32).to_le_bytes());
        self.data.extend([0; 6]); // top-left
        self.data.extend(u24(width - 1));
        self.data.extend(u24(height - 1));
        self.last = Some((Instant::now(), self.data.len()));
        self.data.extend(u24(INTERVAL.as_millis() as u32));
        self.data.push(3); // replace and clear before the next frame
        self.data.extend(payload);
        self.frames += 1;
        Ok(true)
    }

    fn finish(self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.data.len() + 44);
        out.extend(b"RIFF");
        out.extend((36 + self.data.len() as u32).to_le_bytes());
        out.extend(b"WEBPVP8X\x0a\0\0\0\x02\0\0\0");
        out.extend(u24(self.width - 1));
        out.extend(u24(self.height - 1));
        out.extend(b"ANIM\x06\0\0\0\0\0\0\xff\0\0");
        out.extend(self.data);
        out
    }
}

/// A screenshot may include VP8X and color-profile chunks before its VP8 keyframe.
/// Only the compressed image chunk belongs inside ANMF.
fn vp8_frame(image: &[u8]) -> Option<&[u8]> {
    let mut chunks = image.get(12..)?;
    while chunks.len() >= 8 {
        let len = u32::from_le_bytes(chunks[4..8].try_into().ok()?) as usize;
        let (chunk, rest) = chunks.split_at_checked(8 + len + len % 2)?;
        if &chunk[..4] == b"VP8 " && len >= 10 && &chunk[11..14] == b"\x9d\x01\x2a" {
            return Some(chunk);
        }
        chunks = rest;
    }
    None
}
