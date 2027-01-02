//! Phone access is host-local. Restoring a workspace backup must never
//! re-enable revoked devices or transfer their notification registrations.
use super::{Arc, Duration, HashMap, LIFETIME, PhoneAction, Result, now, push, uuid, watch};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::time::Instant;
use tuki_protocol::{PairedDevice, PhoneSettings, PushPlatform, RemoteAccess};

#[cfg(test)]
mod tests;
mod web_push;

const PAIR_WINDOW: Duration = Duration::from_secs(300);
const DENIED: &str = "Phone access expired or revoked.";

pub(in crate::runtime) fn secret() -> Result<String> {
    let mut bytes = [0u8; 32];
    aws_lc_rs::rand::fill(&mut bytes).map_err(|_| "Could not create a device key.")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub(in crate::runtime) fn valid_name(name: &str) -> bool {
    !name.trim().is_empty() && name.len() <= 160 && !name.chars().any(char::is_control)
}

/// Paired devices and linked hosts share this private file. Backups and uploads leave it out.
pub(in crate::runtime) fn open_private(path: &std::path::Path) -> Result<Connection> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .mode(0o600)
            .open(path)?;
    }
    Ok(Connection::open(path)?)
}

/// An invitation that works once within five minutes. Only its digest is kept.
pub(in crate::runtime) struct OneUse {
    digest: [u8; 32],
    until: Instant,
}

impl OneUse {
    pub(in crate::runtime) fn issue() -> Result<(String, Self)> {
        let code = secret()?;
        let invitation = Self {
            digest: Sha256::digest(&code).into(),
            until: Instant::now() + PAIR_WINDOW,
        };
        Ok((code, invitation))
    }

    pub(in crate::runtime) fn accepts(&self, code: &str) -> bool {
        Instant::now() < self.until
            && aws_lc_rs::constant_time::verify_slices_are_equal(
                &self.digest,
                &Sha256::digest(code),
            )
            .is_ok()
    }

    #[cfg(test)]
    pub(in crate::runtime) fn expire(&mut self) {
        self.until = Instant::now();
    }
}

#[derive(Clone)]
pub(in crate::runtime) struct Grant {
    pub(in crate::runtime) loopback: bool,
    id: String,
    pub(in crate::runtime) host: Option<String>,
    expires: Option<i64>,
    // None is a companion. Only a workspace grant can opt in to a terminal.
    pub(super) workspace_terminal: Option<bool>,
    revoked: watch::Receiver<bool>,
    _presence: Arc<()>,
}

impl Grant {
    pub(in crate::runtime) fn linked(
        host: String,
        id: String,
        workspace: bool,
        revoked: watch::Receiver<bool>,
    ) -> Self {
        Self {
            id,
            _presence: Arc::new(()),
            host: Some(host),
            loopback: false,
            expires: None,
            workspace_terminal: workspace.then_some(false),
            revoked,
        }
    }

    pub(in crate::runtime) fn workspace(&self) -> bool {
        self.workspace_terminal.is_some()
    }

    pub(in crate::runtime) fn access(&self) -> RemoteAccess {
        RemoteAccess {
            expires: self.expires,
            host: self.host.clone(),
            id: self.id.clone(),
            workspace: self.workspace(),
            terminal: self.workspace_terminal == Some(true),
        }
    }

    pub(in crate::runtime) fn end_reason(&self) -> &'static str {
        if !*self.revoked.borrow() && self.expires.is_some_and(|expiry| expiry <= now() as i64) {
            "Browser access expired"
        } else {
            "Device access ended"
        }
    }

    pub(in crate::runtime) fn invalid(&self) -> bool {
        *self.revoked.borrow() || self.expires.is_some_and(|expiry| expiry <= now() as i64)
    }

    pub(in crate::runtime) fn check(&self) -> Result<()> {
        if self.invalid() {
            return Err(DENIED.into());
        }
        Ok(())
    }

    pub(super) async fn revoked(&mut self) {
        let wait = self.revoked.wait_for(|revoked| *revoked);
        if let Some(until) = self.expires {
            let remaining = (until as u64).saturating_sub(now());
            let _ = tokio::time::timeout(Duration::from_millis(remaining), wait).await;
        } else {
            let _ = wait.await;
        }
    }
}

pub(super) fn valid_device(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

struct Challenge {
    issuer: Option<watch::Sender<bool>>,
    local: bool,
    code: OneUse,
    workspace_terminal: Option<bool>,
}

struct Device {
    id: String,
    expires: Option<i64>,
    workspace_terminal: Option<bool>,
}

struct Devices {
    db: Connection,
    challenge: Option<Challenge>,
    sessions: HashMap<String, watch::Sender<bool>>,
    viewers: HashMap<String, std::sync::Weak<()>>,
    web_sends: HashMap<String, watch::Sender<bool>>,
}

impl Devices {
    fn new(db: Connection) -> Result<Self> {
        db.execute_batch(
            "PRAGMA secure_delete = ON;
             CREATE TABLE IF NOT EXISTS phones (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, digest BLOB NOT NULL UNIQUE,
                expires INTEGER, push TEXT
             ) STRICT;
             CREATE TABLE IF NOT EXISTS vapid (id INTEGER PRIMARY KEY CHECK(id=1), key BLOB NOT NULL) STRICT;
             CREATE TABLE IF NOT EXISTS web_push (
                device TEXT PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE, subscription TEXT NOT NULL,
                choices TEXT NOT NULL, revision TEXT NOT NULL UNIQUE, since INTEGER NOT NULL
             ) STRICT;
             CREATE TRIGGER IF NOT EXISTS remove_web_push AFTER DELETE ON phones
                BEGIN DELETE FROM web_push WHERE device=OLD.id; END;",
        )?;
        // Existing native and browser pairings remain companions on upgrade.
        if !db.column_exists(None, "phones", "workspace_terminal")? {
            db.execute_batch(
                "ALTER TABLE phones ADD COLUMN workspace_terminal INTEGER
                 CHECK (workspace_terminal IS NULL OR
                        (expires IS NOT NULL AND workspace_terminal IN (0,1)));",
            )?;
        }
        Ok(Self {
            db,
            challenge: None,
            sessions: HashMap::new(),
            viewers: HashMap::new(),
            web_sends: HashMap::new(),
        })
    }

    fn list(&self) -> Result<Vec<PairedDevice>> {
        self.db
            .execute("DELETE FROM phones WHERE expires <= ?1", [now() as i64])?;
        let mut stmt = self
            .db
            .prepare("SELECT id, name, workspace_terminal, expires FROM phones ORDER BY rowid")?;
        Ok(stmt
            .query_map([], |row| {
                let terminal = row.get::<_, Option<bool>>(2)?;
                Ok(PairedDevice {
                    online: self
                        .viewers
                        .get(&row.get::<_, String>(0)?)
                        .is_some_and(|v| v.strong_count() > 0)
                        .then_some(true),
                    id: row.get(0)?,
                    name: row.get(1)?,
                    expires: row.get(3)?,
                    workspace: terminal.map(|_| true),
                    terminal,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?)
    }

    fn subscribe(&mut self, id: String) -> watch::Receiver<bool> {
        self.sessions
            .entry(id)
            .or_insert_with(|| watch::channel(false).0)
            .subscribe()
    }

    fn revoke(&mut self, id: &str) -> Result<bool> {
        let removed = self.db.execute("DELETE FROM phones WHERE id = ?1", [id])?;
        self.web_sends.remove(id);
        self.viewers.remove(id);
        if let Some(sessions) = self.sessions.remove(id) {
            sessions.send_replace(true);
        }
        Ok(removed != 0)
    }

    fn find(&self, token: &str, browser: bool) -> Result<Option<Device>> {
        let digest: [u8; 32] = Sha256::digest(token).into();
        Ok(self
            .db
            .query_row(
                "SELECT id, expires, workspace_terminal FROM phones WHERE digest = ?1 AND (expires IS NOT NULL) = ?2
               AND (expires IS NULL OR expires > ?3)",
                params![&digest[..], browser, now() as i64],
                |row| Ok(Device {
                    id: row.get(0)?,
                    expires: row.get(1)?,
                    workspace_terminal: row.get(2)?,
                }),
            )
            .optional()?)
    }
}

// A local-only host can retire saved grants without activating the listener,
// creating a pairing challenge or subscribing to push notifications.
pub(in crate::runtime) async fn manage_saved(action: PhoneAction) -> Result<PhoneSettings> {
    let revoke = match action {
        PhoneAction::List => None,
        PhoneAction::Revoke { id } => Some(id),
        _ => return Err("Enable phone access on the host first.".into()),
    };
    tokio::task::spawn_blocking(move || {
        let mut reply = PhoneSettings {
            revoked: revoke.as_ref().map(|_| false),
            ..Default::default()
        };
        let Some(dir) = &crate::paths::get().data else {
            return Ok(reply);
        };
        let path = dir.join("phones.sqlite3");
        if !path.try_exists()? {
            return Ok(reply);
        }
        let db = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        let mut saved = Devices::new(db)?;
        if let Some(id) = revoke {
            reply.revoked = Some(saved.revoke(&id)?);
        }
        reply.devices = saved.list()?;
        Ok(reply)
    })
    .await?
}

#[derive(Clone)]
pub(in crate::runtime) struct Registry {
    pub(super) origin: String,
    inner: Arc<std::sync::Mutex<Devices>>,
}

impl Registry {
    pub(in crate::runtime) fn open(origin: String, path: &std::path::Path) -> Result<Self> {
        Self::new(origin, open_private(path)?)
    }

    fn new(origin: String, db: Connection) -> Result<Self> {
        Ok(Self {
            origin,
            inner: Arc::new(std::sync::Mutex::new(Devices::new(db)?)),
        })
    }

    // Serialize the durable edit and its live revocation in the same order,
    // off the runtime and outside the conversation lock.
    async fn run<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Devices) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut devices = inner.lock().map_err(|_| "Phone registry unavailable.")?;
            f(&mut devices)
        })
        .await?
    }

    pub(in crate::runtime) async fn manage(&self, action: PhoneAction) -> Result<PhoneSettings> {
        self.change(action, None).await
    }

    pub(in crate::runtime) async fn delegated(
        &self,
        operation: tuki_protocol::ClientOperation,
        revoked: watch::Sender<bool>,
    ) -> Result<PhoneSettings> {
        use tuki_protocol::ClientOperation as Op;
        let action = match operation {
            Op::Pair => PhoneAction::Pair,
            Op::PairWorkspace => PhoneAction::PairWorkspace { terminal: false },
            Op::List => PhoneAction::List,
            Op::Revoke { id } => PhoneAction::Revoke { id },
        };
        self.change(action, Some(revoked)).await
    }

    async fn change(
        &self,
        action: PhoneAction,
        issuer: Option<watch::Sender<bool>>,
    ) -> Result<PhoneSettings> {
        let origin = self.origin.clone();
        self.run(move |d| {
            let revoked = issuer.as_ref().map(watch::Sender::borrow);
            if revoked.as_deref() == Some(&true) {
                return Err(DENIED.into());
            }
            let mut reply = PhoneSettings {
                origin: (!origin.is_empty()).then_some(origin),
                ..Default::default()
            };
            match action {
                PhoneAction::List => (),
                PhoneAction::PairLocal | PhoneAction::Pair | PhoneAction::PairWorkspace { .. } => {
                    let (pair, code) = OneUse::issue()?;
                    d.challenge = Some(Challenge {
                        local: matches!(action, PhoneAction::PairLocal),
                        issuer: issuer.clone(),
                        code,
                        workspace_terminal: match action {
                            PhoneAction::PairWorkspace { terminal } => Some(terminal),
                            PhoneAction::PairLocal => Some(false),
                            _ => None,
                        },
                    });
                    reply.pair = Some(pair);
                }
                PhoneAction::Revoke { id } => reply.revoked = Some(d.revoke(&id)?),
                PhoneAction::Linked { .. } | PhoneAction::Forget => {
                    return Err("Only phones can disconnect themselves.".into());
                }
            }
            reply.devices = d.list()?;
            Ok(reply)
        })
        .await
    }

    pub(in crate::runtime) async fn pair(
        &self,
        code: String,
        name: String,
        browser: bool,
    ) -> Result<String> {
        self.redeem(code, name, browser, false).await
    }
    pub(super) async fn redeem(
        &self,
        code: String,
        name: String,
        browser: bool,
        local: bool,
    ) -> Result<String> {
        if !valid_name(&name) {
            return Err("Choose a short device name.".into());
        }
        self.run(move |d| {
            let challenge = d.challenge.as_ref().ok_or(DENIED)?;
            let revoked = challenge.issuer.as_ref().map(watch::Sender::borrow);
            if challenge.local != local
                || revoked.as_deref() == Some(&true)
                || (!browser && challenge.workspace_terminal.is_some())
                || !challenge.code.accepts(&code)
            {
                return Err(DENIED.into());
            }
            let device = secret()?;
            let digest: [u8; 32] = if local {
                Sha256::digest(format!("local:{device}"))
            } else {
                Sha256::digest(&device)
            }.into();
            let expires = browser.then(|| (now() + LIFETIME * 1000) as i64);
            d.db.execute(
                "INSERT INTO phones (id,name,digest,expires,workspace_terminal) VALUES (?1,?2,?3,?4,?5)",
                params![uuid(), name.trim(), &digest[..], expires, challenge.workspace_terminal],
            )?;
            drop(revoked);
            d.challenge = None;
            Ok(device)
        })
        .await
    }

    pub(in crate::runtime) async fn login(&self, token: String, browser: bool) -> Result<Grant> {
        self.run(move |d| {
            let device = d.find(&token, browser)?.ok_or(DENIED)?;
            let revoked = d.subscribe(device.id.clone());
            let entry = d.viewers.entry(device.id.clone()).or_default();
            let presence = entry.upgrade().unwrap_or_default();
            *entry = Arc::downgrade(&presence);
            Ok(Grant {
                loopback: false,
                _presence: presence,
                id: device.id,
                host: None,
                expires: device.expires,
                workspace_terminal: device.workspace_terminal,
                revoked,
            })
        })
        .await
    }

    pub(super) async fn forget_cookie(&self, token: String) -> Result<()> {
        self.run(move |d| {
            if let Some(device) = d.find(&token, true)? {
                d.revoke(&device.id)?;
            }
            Ok(())
        })
        .await
    }

    pub(in crate::runtime) async fn forget(&self, grant: &Grant) -> Result<()> {
        let id = grant.id.clone();
        self.run(move |d| {
            d.revoke(&id)?;
            Ok(())
        })
        .await
    }

    pub(in crate::runtime) async fn register(
        &self,
        grant: &Grant,
        platform: PushPlatform,
        token: String,
    ) -> Result<()> {
        // Reject malformed addresses before replacing a working registration.
        let valid = match platform {
            PushPlatform::Ios => {
                token.len().is_multiple_of(2) && token.bytes().all(|b| b.is_ascii_hexdigit())
            }
            PushPlatform::Android => token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.:=-".contains(&b)),
        };
        if grant.expires.is_some() || token.is_empty() || token.len() > 4096 || !valid {
            return Err("Invalid push registration.".into());
        }
        let id = grant.id.clone();
        self.run(move |d| {
            let address = serde_json::to_string(&(platform, token))?;
            let transaction = d.db.transaction()?;
            transaction.execute("UPDATE phones SET push = NULL WHERE push = ?1", [&address])?;
            if transaction.execute(
                "UPDATE phones SET push = ?1 WHERE id = ?2 AND expires IS NULL",
                params![address, id],
            )? != 1
            {
                return Err(DENIED.into());
            }
            transaction.commit()?;
            Ok(())
        })
        .await
    }

    async fn recipients(&self) -> Result<Vec<(PushPlatform, String, watch::Receiver<bool>)>> {
        self.run(move |d| {
            let rows = d
                .db
                .prepare("SELECT id, push FROM phones WHERE push IS NOT NULL AND expires IS NULL")?
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut recipients = Vec::new();
            for (id, value) in rows {
                let (platform, token) = serde_json::from_str(&value)?;
                recipients.push((platform, token, d.subscribe(id)));
            }
            Ok(recipients)
        })
        .await
    }

    pub(in crate::runtime) fn notify(&self, thread_id: &str, approval: bool) {
        if std::env::var_os("TUKI_PUSH_RELAY_FILE").is_none() {
            return;
        }
        let devices = self.clone();
        let id = thread_id.to_owned();
        tokio::spawn(async move {
            let Ok(recipients) = devices.recipients().await else {
                return;
            };
            for (platform, token, mut revoked) in recipients {
                let thread_id = id.clone();
                tokio::spawn(async move {
                    tokio::select! {
                        biased;
                        _ = revoked.wait_for(|stop| *stop) => (),
                        () = push::send(platform, token, thread_id, approval) => (),
                    }
                });
            }
        });
    }
}
