//! This host's identity, the hosts it links to and the hosts that may list it.
//! Outgoing links need their secret again. Incoming grants keep only a digest.
use super::phones::{OneUse, open_private, secret, valid_name};
use crate::runtime::{Arc, HashMap, Result, now, uuid, watch};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use tuki_protocol::HostGrant;

/// Never derive Debug. The secret signs in to the other host.
#[derive(Clone)]
pub(super) struct Saved {
    pub id: String,
    pub name: String,
    pub origin: String,
    pub secret: String,
    pub control: bool,
    pub manage_clients: bool,
}

pub(super) struct Grant {
    pub id: String,
    pub control: bool,
    pub manage_clients: bool,
    pub revoked: watch::Receiver<bool>,
    pub issuer: watch::Sender<bool>,
}

struct Links {
    db: Connection,
    invitation: Option<(OneUse, bool, bool)>,
    sessions: HashMap<String, watch::Sender<bool>>,
}

#[derive(Clone)]
pub(super) struct Registry(Arc<std::sync::Mutex<Links>>);

impl Links {
    fn grant(&self, token: &str) -> Result<Option<(String, bool, bool)>> {
        let digest: [u8; 32] = Sha256::digest(token).into();
        Ok(self
            .db
            .query_row(
                "SELECT id, control, manage_clients FROM host_grants WHERE digest = ?1",
                [&digest[..]],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?)
    }

    fn revoke(&mut self, id: &str) -> Result<bool> {
        let removed = self
            .db
            .execute("DELETE FROM host_grants WHERE id = ?1", [id])?;
        if let Some(sessions) = self.sessions.remove(id) {
            sessions.send_replace(true);
        }
        Ok(removed != 0)
    }

    fn touch(&self, id: &str) -> Result<()> {
        self.db.execute(
            "UPDATE host_grants SET used = ?1 WHERE id = ?2",
            params![now() as i64, id],
        )?;
        Ok(())
    }

    fn saved(&self) -> Result<Vec<Saved>> {
        Ok(self
            .db
            .prepare("SELECT id, name, origin, secret, control, manage_clients FROM host_links ORDER BY rowid")?
            .query_map([], |row| {
                Ok(Saved {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    origin: row.get(2)?,
                    secret: row.get(3)?,
                    control: row.get(4)?,
                    manage_clients: row.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }
}

impl Registry {
    pub fn open(path: &std::path::Path) -> Result<(Self, String, Option<String>)> {
        let db = open_private(path)?;
        db.execute_batch(
            "PRAGMA secure_delete = ON;
             CREATE TABLE IF NOT EXISTS host (
                one INTEGER PRIMARY KEY CHECK (one = 1), id TEXT NOT NULL, name TEXT
             ) STRICT;
             CREATE TABLE IF NOT EXISTS host_grants (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, digest BLOB NOT NULL UNIQUE,
                used INTEGER NOT NULL
             ) STRICT;
             CREATE TABLE IF NOT EXISTS remote_tasks (
                host TEXT NOT NULL, owner TEXT NOT NULL, task TEXT NOT NULL,
                PRIMARY KEY (host, task)
             ) STRICT;
             CREATE TABLE IF NOT EXISTS host_links (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, origin TEXT NOT NULL,
                secret TEXT NOT NULL
             ) STRICT;",
        )?;
        // A pre-existing link only ever authorized listing.
        for table in ["host_grants", "host_links"] {
            if !db.column_exists(None, table, "manage_clients")? {
                db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN manage_clients INTEGER NOT NULL DEFAULT 0 CHECK(manage_clients IN (0,1))"))?;
            }
            if !db.column_exists(None, table, "control")? {
                db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN control INTEGER NOT NULL DEFAULT 0 CHECK(control IN (0,1))"))?;
            }
        }
        db.execute("INSERT OR IGNORE INTO host VALUES (1, ?1, NULL)", [uuid()])?;
        let (id, name) = db.query_row("SELECT id, name FROM host", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
        let links = Links {
            db,
            invitation: None,
            sessions: HashMap::new(),
        };
        Ok((Self(Arc::new(std::sync::Mutex::new(links))), id, name))
    }

    async fn run<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Links) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let links = self.0.clone();
        tokio::task::spawn_blocking(move || {
            let mut links = links.lock().map_err(|_| "Host registry unavailable.")?;
            f(&mut links)
        })
        .await?
    }

    pub async fn rename(&self, name: String) -> Result<()> {
        self.run(move |links| {
            links.db.execute("UPDATE host SET name = ?1", [name])?;
            Ok(())
        })
        .await
    }

    pub async fn invite(&self, control: bool, manage_clients: bool) -> Result<String> {
        self.run(move |links| {
            let (code, invitation) = OneUse::issue()?;
            links.invitation = Some((invitation, control, manage_clients));
            Ok(code)
        })
        .await
    }

    pub async fn redeem(&self, code: String, name: String) -> Result<Option<(String, bool, bool)>> {
        if !valid_name(&name) {
            return Ok(None);
        }
        self.run(move |links| {
            let Some((_, control, manage_clients)) = links.invitation.as_ref().filter(|(i, _, _)| i.accepts(&code)) else {
                return Ok(None);
            };
            let (control, manage_clients) = (*control, *manage_clients);
            let key = secret()?;
            let digest: [u8; 32] = Sha256::digest(&key).into();
            links.db.execute(
                "INSERT INTO host_grants (id, name, digest, used, control, manage_clients) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![uuid(), name.trim(), &digest[..], now() as i64, control, manage_clients],
            )?;
            links.invitation = None;
            Ok(Some((key, control, manage_clients)))
        })
        .await
    }

    pub async fn login(&self, token: String) -> Result<Option<Grant>> {
        self.run(move |links| {
            let Some((id, control, manage_clients)) = links.grant(&token)? else {
                return Ok(None);
            };
            links.touch(&id)?;
            let issuer = links
                .sessions
                .entry(id.clone())
                .or_insert_with(|| watch::channel(false).0)
                .clone();
            Ok(Some(Grant {
                id,
                control,
                manage_clients,
                revoked: issuer.subscribe(),
                issuer,
            }))
        })
        .await
    }

    /// Keep the last use current when a long connection ends.
    pub async fn leave(&self, grant: Grant) -> Result<()> {
        self.run(move |links| links.touch(&grant.id)).await
    }

    /// Returns the link that ended. An unknown secret already has no access.
    pub async fn forget(&self, token: String) -> Result<Option<String>> {
        self.run(move |links| {
            let Some((id, _, _)) = links.grant(&token)? else {
                return Ok(None);
            };
            Ok(links.revoke(&id)?.then_some(id))
        })
        .await
    }

    pub async fn revoke(&self, id: String) -> Result<bool> {
        self.run(move |links| links.revoke(&id)).await
    }

    pub async fn grants(&self) -> Result<Vec<HostGrant>> {
        self.run(|links| {
            Ok(links
                .db
                .prepare("SELECT id, name, used, control, manage_clients FROM host_grants ORDER BY rowid")?
                .query_map([], |row| {
                    let id: String = row.get(0)?;
                    Ok(HostGrant {
                        control: row.get(3)?,
                        manage_clients: row.get::<_, bool>(4)?.then_some(true),
                        connected: links
                            .sessions
                            .get(&id)
                            .is_some_and(|s| s.receiver_count() > 0),
                        id,
                        name: row.get(1)?,
                        used: row.get::<_, i64>(2)? as u64,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    pub fn saved(&self) -> Result<Vec<Saved>> {
        let links = self.0.lock().map_err(|_| "Host registry unavailable.")?;
        links.saved()
    }

    // Only identifiers survive a restart. Never restore an agent's wake permission.
    pub async fn pending(&self) -> Result<Vec<(String, String, String)>> {
        self.run(|links| {
            Ok(links
                .db
                .prepare("SELECT host,owner,task FROM remote_tasks")?
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
                .collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    pub async fn track(&self, link: Saved, owner: String, task: String) -> Result<()> {
        self.run(move |links| {
            let inserted = links.db.execute(
                "INSERT INTO remote_tasks (host, owner, task)
                 SELECT id, ?2, ?3 FROM host_links WHERE id = ?1 AND control = 1 AND secret = ?4",
                params![link.id, owner, task, link.secret],
            )?;
            if inserted == 0 {
                return Err("Link removed.".into());
            }
            Ok(())
        })
        .await
    }

    pub async fn release(&self, host: String, task: String) -> Result<()> {
        self.run(move |links| {
            links.db.execute(
                "DELETE FROM remote_tasks WHERE host=?1 AND task=?2",
                params![host, task],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn save_link(&self, link: Saved, ended: Option<String>) -> Result<()> {
        self.run(move |links| {
            let tx = links.db.transaction()?;
            if let Some(secret) = ended {
                if tx.execute("DELETE FROM host_links WHERE id=?1 AND secret=?2", params![link.id, secret])? != 1 {
                    return Err("This link changed. Refresh the list and try again.".into());
                }
                tx.execute("DELETE FROM remote_tasks WHERE host=?1", [&link.id])?;
            }
            tx.execute(
                "INSERT INTO host_links (id, name, origin, secret, control, manage_clients) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![link.id, link.name, link.origin, link.secret, link.control, link.manage_clients],
            )?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    pub async fn rename_link(&self, id: String, name: String) -> Result<()> {
        self.run(move |links| {
            links.db.execute(
                "UPDATE host_links SET name = ?1 WHERE id = ?2",
                params![name, id],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn unlink(&self, id: String) -> Result<Option<Saved>> {
        self.run(move |links| {
            let link = links.saved()?.into_iter().find(|link| link.id == id);
            let tx = links.db.transaction()?;
            tx.execute("DELETE FROM remote_tasks WHERE host=?1", [&id])?;
            tx.execute("DELETE FROM host_links WHERE id = ?1", [id])?;
            tx.commit()?;
            Ok(link)
        })
        .await
    }
}
