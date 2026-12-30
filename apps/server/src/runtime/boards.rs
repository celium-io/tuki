//! The owning thread stores one scene. A joining thread stores only its address
//! and its own agent permission. Drawings never enter session or list snapshots.
use super::{
    Arc, Hub, ReadBoard, Result, SharedBoards, Value, WriteBoard, agent_tools::Caller, now, uuid,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use tuki_protocol::{
    BoardAccess as Access, BoardAction as Action, BoardLoss as Loss, BoardPeer,
    BoardPeerAction as Peer, BoardRequest, BoardState as State, BoardView, PendingBoard,
};

#[derive(Debug)]
pub(super) struct MissingBoard;
impl std::fmt::Display for MissingBoard {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("This thread has no shared board of its own. Ask the owner to choose Create shared board in Share.")
    }
}
impl std::error::Error for MissingBoard {}

pub(super) const STALE: tuki_protocol::WorkspaceErrorCode =
    tuki_protocol::WorkspaceErrorCode::WhiteboardChanged;
pub(super) const DENIED: &str = "Whiteboard access ended or unavailable.";
const EDIT: &str = "This thread cannot edit this whiteboard.";
const LINKED: usize = 64;
const SHAPES: usize = 2000;
const BYTES: usize = 2 * 1024 * 1024;
const TEXT: usize = 32768;
/// Permission changes and saves can interleave. Read the board again before giving up.
const ATTEMPTS: usize = 8;

/// The joined board cannot be opened. Other errors leave the board available.
#[derive(Debug)]
pub(super) struct Lost(pub Loss, pub &'static str);
impl std::fmt::Display for Lost {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.1)
    }
}
impl std::error::Error for Lost {}
/// The owner's own storage failed. That says nothing about access.
const UNREADABLE: Lost = Lost(Loss::Offline, "The board owner cannot read this board.");

/// Unanswered requests by owning thread, with the permission counter they belong to.
type Requests = BTreeMap<String, (u64, Vec<BoardRequest>)>;
#[derive(Default)]
pub(super) struct BoardRequests(std::sync::Mutex<Requests>);
impl BoardRequests {
    fn lock(&self) -> std::sync::MutexGuard<'_, Requests> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

// A version reads "<drawing>.<permission changes>". Boards saved by earlier
// versions have no counter. A linked computer returns the whole version unread.
fn drawing(version: &str) -> &str {
    version.split_once('.').map_or(version, |(id, _)| id)
}
fn permissions(version: &str) -> u64 {
    version
        .split_once('.')
        .and_then(|(_, count)| count.parse().ok())
        .unwrap_or(0)
}
fn redrawn(version: &str) -> String {
    format!("{}.{}", uuid(), permissions(version))
}
fn regranted(version: &str) -> String {
    format!("{}.{}", drawing(version), permissions(version) + 1)
}
/// A joined board prefixes the owner's revision with its own.
fn drawing_key(revision: &str) -> String {
    revision
        .split(':')
        .map(drawing)
        .collect::<Vec<_>>()
        .join(":")
}
pub(super) fn same_drawing(a: &str, b: &str) -> bool {
    drawing_key(a) == drawing_key(b)
}

#[derive(Serialize, Deserialize)]
struct Board {
    version: String,
    agent: Access,
    content: Content,
}
#[derive(Serialize, Deserialize)]
enum Content {
    Local {
        elements: Vec<Value>,
        grants: Vec<Grant>,
    },
    Remote {
        host: String,
        owner: String,
        id: String,
    },
}
#[derive(Serialize, Deserialize)]
struct Grant {
    link: String,
    request: BoardRequest,
}

fn empty() -> BoardView {
    BoardView {
        state: State::Private,
        revision: String::new(),
        drawing: String::new(),
        access: Access::Off,
        agent: Access::Off,
        requests: vec![],
        lost: None,
        elements: None,
    }
}

fn point(value: &Value) -> bool {
    value.as_array().is_some_and(|v| {
        v.len() == 2
            && v.iter()
                .all(|n| n.as_f64().is_some_and(|n| n.abs() <= 1_000_000.))
    })
}

fn fields(e: &Value) -> bool {
    let Some(map) = e.as_object() else {
        return false;
    };
    let identifier = |v: &Value| v.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 128);
    let scalar = |v: &Value| v.as_f64().is_some_and(|n| n.abs() <= 1_000_000.);
    let optional = |v: &Value| v.is_null() || identifier(v);
    map.iter().all(|(key, v)| match key.as_str() {
        "id" | "type" => identifier(v),
        "x" | "y" | "angle" => scalar(v),
        "width" | "height" => scalar(v) && v.as_f64().is_some_and(|n| n >= 0.),
        "strokeWidth" | "roughness" | "fontSize" | "lineHeight" | "opacity" | "fontFamily" => {
            v.as_f64().is_some_and(|n| (0.0..=1024.).contains(&n))
        }
        "updated" | "seed" | "versionNonce" | "version" => v.as_i64().is_some(),
        "strokeColor" | "backgroundColor" => v.as_str().is_some_and(|s| {
            s == "transparent"
                || (s.len() <= 10
                    && s.starts_with('#')
                    && s[1..].bytes().all(|b| b.is_ascii_hexdigit()))
        }),
        "index" | "containerId" | "startArrowhead" | "endArrowhead" => optional(v),
        "text" | "originalText" => v.as_str().is_some_and(|s| s.len() <= 32768),
        "textAlign" | "verticalAlign" | "fillStyle" | "strokeStyle" => identifier(v),
        "locked" | "autoResize" | "isDeleted" | "simulatePressure" | "elbowed" => v.is_boolean(),
        "startIsSpecial" | "endIsSpecial" => v.is_null() || v.is_boolean(),
        "customData" | "link" | "frameId" => v.is_null(),
        "groupIds" => v
            .as_array()
            .is_some_and(|a| a.len() <= 128 && a.iter().all(identifier)),
        "roundness" => {
            v.is_null()
                || (v["type"].is_u64()
                    && (v["value"].is_null() || scalar(&v["value"]))
                    && v.as_object()
                        .is_some_and(|o| o.keys().all(|k| matches!(k.as_str(), "type" | "value"))))
        }
        "boundElements" => {
            v.is_null()
                || v.as_array().is_some_and(|a| {
                    a.len() <= 2000
                        && a.iter().all(|b| {
                            identifier(&b["id"])
                                && matches!(b["type"].as_str(), Some("arrow" | "text"))
                                && b.as_object().is_some_and(|o| o.len() == 2)
                        })
                })
        }
        "startBinding" | "endBinding" => {
            v.is_null()
                || (identifier(&v["elementId"])
                    && scalar(&v["focus"])
                    && scalar(&v["gap"])
                    && (v["fixedPoint"].is_null() || point(&v["fixedPoint"]))
                    && v.as_object().is_some_and(|o| {
                        o.keys().all(|k| {
                            matches!(k.as_str(), "elementId" | "focus" | "gap" | "fixedPoint")
                        })
                    }))
        }
        "fixedSegments" => {
            v.is_null()
                || v.as_array().is_some_and(|a| {
                    a.iter().all(|s| {
                        point(&s["start"])
                            && point(&s["end"])
                            && s["index"].is_u64()
                            && s.as_object().is_some_and(|o| o.len() == 3)
                    })
                })
        }
        "points" => v
            .as_array()
            .is_some_and(|p| (1..=32768).contains(&p.len()) && p.iter().all(point)),
        "lastCommittedPoint" => v.is_null() || point(v),
        "pressures" => v
            .as_array()
            .is_some_and(|a| a.len() <= 32768 && a.iter().all(scalar)),
        _ => false,
    })
}

/// What stops a shape from being shared, in words for the person who drew it.
fn flaw(e: &Value) -> Option<&'static str> {
    if !matches!(
        e["type"].as_str(),
        Some("rectangle" | "ellipse" | "diamond" | "line" | "arrow" | "freedraw" | "text")
    ) {
        return Some("cannot be shared. Shared boards hold shapes and text. Remove it to save.");
    }
    if !e["link"].is_null() {
        return Some("has a link. Shared boards cannot hold links. Remove the link to save.");
    }
    if !e["frameId"].is_null() {
        return Some("belongs to a frame. Shared boards cannot hold frames. Remove it to save.");
    }
    if ["text", "originalText"]
        .iter()
        .any(|k| e[k].as_str().is_some_and(|s| s.len() > TEXT))
    {
        return Some("is too long. Split it into shorter texts to save.");
    }
    let complete = ["x", "y", "width", "height"]
        .iter()
        .all(|k| e[k].is_number())
        && e["id"].is_string()
        && e["isDeleted"] != true
        && (e["type"] != "text" || e["text"].is_string())
        && (!matches!(e["type"].as_str(), Some("arrow" | "line" | "freedraw"))
            || e["points"].is_array())
        && (e["type"] != "freedraw" || e["pressures"].is_array());
    (!complete || !fields(e)).then_some("has invalid or oversized data. Draw it again to save.")
}

fn describe(e: &Value) -> String {
    let kind = match e["type"].as_str() {
        Some("freedraw") => "pencil stroke",
        Some("magicframe") => "frame",
        Some(
            kind @ ("rectangle" | "ellipse" | "diamond" | "line" | "arrow" | "text" | "frame"
            | "image"),
        ) => kind,
        _ => "item",
    };
    if let Some(text) = e["text"].as_str().map(str::trim).filter(|t| !t.is_empty()) {
        let start: String = text.chars().take(40).collect();
        return format!("The text “{start}”");
    }
    match (e["x"].as_f64(), e["y"].as_f64()) {
        (Some(x), Some(y)) => format!("The {kind} at {x:.0}, {y:.0}"),
        _ => format!("The {kind}"),
    }
}

pub(super) fn validate(elements: &[Value]) -> Result<()> {
    if elements.len() > SHAPES {
        return Err(format!(
            "This drawing has {} shapes. A shared board can hold up to {SHAPES}. Remove some to save.",
            elements.len()
        )
        .into());
    }
    if serde_json::to_vec(elements)?.len() > BYTES {
        return Err(
            "This drawing is larger than 2 MiB. Remove some shapes or pencil strokes to save."
                .into(),
        );
    }
    let mut ids = HashSet::new();
    for e in elements {
        let mut safe = e.clone();
        super::agent_tools::secrets::redact(&mut safe);
        if safe != *e {
            // Never repeat the text in an error.
            return Err("A shape holds what looks like a secret. Remove it to save.".into());
        }
        if let Some(problem) = flaw(e) {
            return Err(format!("{} {problem}", describe(e)).into());
        }
        if !e["id"].as_str().is_some_and(|id| ids.insert(id)) {
            return Err("Two shapes have the same ID. Draw one of them again to save.".into());
        }
    }
    Ok(())
}

impl Board {
    fn new(content: Content) -> Self {
        Self {
            version: uuid(),
            agent: Access::Off,
            content,
        }
    }

    fn local(&self, known: Option<&str>) -> Result<BoardView> {
        let Content::Local { elements, grants } = &self.content else {
            return Err(DENIED.into());
        };
        let current = drawing(&self.version);
        Ok(BoardView {
            state: State::Owner,
            revision: self.version.clone(),
            drawing: current.to_owned(),
            access: Access::Edit,
            agent: self.agent,
            requests: grants.iter().map(|g| g.request.clone()).collect(),
            lost: None,
            elements: (known.map(drawing) != Some(current)).then(|| elements.clone()),
        })
    }

    fn joined(&self, mut view: BoardView) -> BoardView {
        view.revision = format!("{}:{}", self.version, view.revision);
        view.drawing = drawing_key(&view.revision);
        view.agent = self.agent;
        view
    }

    /// Apply one owner action. The permission counter guards a review and the
    /// drawing guards a save, so neither can refuse the other.
    fn change(&mut self, action: &Action) -> Result<()> {
        let Content::Local { elements, grants } = &mut self.content else {
            return Err(DENIED.into());
        };
        let current = permissions(&self.version);
        // Ending access never waits for another review.
        let reviewed = |revision: &str, access: Access| {
            if access != Access::Off && permissions(revision) != current {
                return Err(STALE);
            }
            Ok(())
        };
        match action {
            Action::Grant {
                id,
                revision,
                access,
            } => {
                let index = grants
                    .iter()
                    .position(|g| g.request.id == *id)
                    .ok_or(DENIED)?;
                reviewed(revision, *access)?;
                if *access == Access::Off {
                    grants.remove(index);
                } else {
                    grants[index].request.access = *access;
                }
            }
            Action::Agent { revision, access } => {
                reviewed(revision, *access)?;
                self.agent = *access;
            }
            Action::StopSharing => {
                grants.clear();
                self.agent = Access::Off;
            }
            Action::Save {
                revision,
                elements: next,
            } => {
                if drawing(revision) != drawing(&self.version) {
                    return Err(STALE.into());
                }
                validate(next)?;
                elements.clone_from(next);
                self.version = redrawn(&self.version);
                return Ok(());
            }
            _ => return Err(STALE.into()),
        }
        self.version = regranted(&self.version);
        Ok(())
    }

    /// Answer one linked thread. A changed version means the board must be stored.
    fn answer(&mut self, link: &str, host: &str, peer: &BoardPeer) -> Result<Access> {
        let Content::Local { elements, grants } = &mut self.content else {
            return Err(DENIED.into());
        };
        let own = grants.iter().position(|g| {
            g.link == link && g.request.thread == peer.thread && g.request.id == peer.id
        });
        match &peer.action {
            Peer::Request { title } => {
                if title.len() > 512
                    || peer.thread.is_empty()
                    || peer.thread.len() > 128
                    || uuid::Uuid::parse_str(&peer.id).is_err()
                    || grants.iter().any(|g| g.request.id == peer.id)
                {
                    return Err(DENIED.into());
                }
                // A lost acknowledgement or a local Leave must not strand a thread.
                // A fresh request always needs fresh permission, even on the same link.
                grants.retain(|g| g.link != link || g.request.thread != peer.thread);
                if grants.len() >= LINKED {
                    return Err(DENIED.into());
                }
                grants.push(Grant {
                    link: link.to_owned(),
                    request: BoardRequest {
                        id: peer.id.clone(),
                        host: host.to_owned(),
                        title: title.clone(),
                        thread: peer.thread.clone(),
                        access: Access::Off,
                        requested: now(),
                    },
                });
                self.version = regranted(&self.version);
                Ok(Access::Off)
            }
            Peer::Leave => {
                grants.remove(own.ok_or(DENIED)?);
                self.version = regranted(&self.version);
                Ok(Access::Off)
            }
            Peer::Read { .. } => Ok(grants[own.ok_or(DENIED)?].request.access),
            Peer::Save {
                revision,
                elements: next,
            } => {
                let access = grants[own.ok_or(DENIED)?].request.access;
                if access != Access::Edit {
                    return Err(EDIT.into());
                }
                if drawing(revision) != drawing(&self.version) {
                    return Err(STALE.into());
                }
                validate(next)?;
                elements.clone_from(next);
                self.version = redrawn(&self.version);
                Ok(access)
            }
        }
    }
}

impl Hub {
    async fn load_board(&self, id: &str) -> Result<Option<Board>> {
        let data = self.store.run(ReadBoard { thread: id.into() }).await?;
        Ok(data.as_str().map(serde_json::from_str).transpose()?)
    }

    /// An agent needs the exact permission it started with. A person's own
    /// permission change must not refuse the drawing they are saving.
    pub(super) async fn check_binding(
        &self,
        thread: &str,
        expected: &str,
        exact: bool,
    ) -> Result<()> {
        self.bound(thread, expected, exact).await.map(|_| ())
    }
    async fn bound(&self, thread: &str, expected: &str, exact: bool) -> Result<Board> {
        self.load_board(thread)
            .await?
            .filter(|row| {
                row.version == expected || (!exact && drawing(&row.version) == drawing(expected))
            })
            .ok_or_else(|| STALE.into())
    }

    /// False means another change was stored first.
    async fn store_board(
        &self,
        id: &str,
        previous: Option<String>,
        row: Option<&Board>,
    ) -> Result<bool> {
        let board = row.map(serde_json::to_value).transpose()?;
        let stored = self
            .store
            .run(WriteBoard {
                thread: id.into(),
                previous,
                board,
            })
            .await?
            == true;
        if stored && let Some(row) = row {
            self.note_requests(id, row);
        }
        Ok(stored)
    }

    fn note_requests(&self, id: &str, row: &Board) {
        let Content::Local { grants, .. } = &row.content else {
            return;
        };
        let count = permissions(&row.version);
        let mut requests = self.board_requests.lock();
        // Two writes can arrive here in either order.
        if requests.get(id).is_some_and(|(seen, _)| *seen >= count) {
            return;
        }
        let open = grants
            .iter()
            .filter(|g| g.request.access == Access::Off)
            .map(|g| g.request.clone())
            .collect();
        requests.insert(id.to_owned(), (count, open));
        drop(requests);
        self.notify();
    }

    pub(super) fn pending_boards(&self, visible: impl Fn(&str) -> bool) -> Vec<PendingBoard> {
        self.board_requests
            .lock()
            .iter()
            .filter(|(id, _)| visible(id))
            .flat_map(|(id, (_, requests))| {
                requests.iter().map(|r| PendingBoard {
                    thread_id: id.clone(),
                    id: r.id.clone(),
                    host: r.host.clone(),
                    title: r.title.clone(),
                    requested: r.requested,
                })
            })
            .collect()
    }

    /// Remove access that belonged to one ended link, or at startup to every link
    /// that is gone, since a server can stop between ending a link and reaching its
    /// boards. A running server names the link, so it never touches a request from
    /// a link that started meanwhile. Every request checks its link again, so a
    /// failure here never leaves access behind.
    pub(super) async fn end_board_links(&self, ended: Option<&str>) {
        if self.remove_ended_links(ended).await.is_err() {
            tracing::warn!("could not remove whiteboard access for ended links");
        }
    }
    async fn remove_ended_links(&self, ended: Option<&str>) -> Result<()> {
        let live = match &self.hosts {
            Some(hosts) if ended.is_none() => Some(hosts.granted().await?),
            _ => None,
        };
        let threads: Vec<String> = serde_json::from_value(self.store.run(SharedBoards).await?)?;
        for id in threads {
            for _ in 0..ATTEMPTS {
                // One damaged board must not keep access on the others.
                let Ok(Some(mut row)) = self.load_board(&id).await else {
                    break;
                };
                let Content::Local { grants, .. } = &mut row.content else {
                    break;
                };
                let before = grants.len();
                grants.retain(|g| {
                    ended != Some(g.link.as_str())
                        && live.as_ref().is_none_or(|live| live.contains(&g.link))
                });
                if grants.len() == before {
                    self.note_requests(&id, &row);
                    break;
                }
                let old = std::mem::take(&mut row.version);
                row.version = regranted(&old);
                if self.store_board(&id, Some(old), Some(&row)).await? {
                    break;
                }
            }
        }
        Ok(())
    }

    pub(super) async fn board_impact(&self, id: &str) -> Result<(Option<[u8; 32]>, Option<usize>)> {
        let data = self.store.run(ReadBoard { thread: id.into() }).await?;
        let Some(raw) = data.as_str() else {
            return Ok((None, None));
        };
        // Include even malformed boards in the transaction check so a damaged board
        // can still be deleted, but a repaired one requires fresh review.
        let readers = match serde_json::from_str::<Board>(raw).map(|row| row.content) {
            Ok(Content::Local { grants, .. }) => Some(
                grants
                    .iter()
                    .filter(|g| g.request.access != Access::Off)
                    .count(),
            ),
            Ok(Content::Remote { .. }) => None,
            Err(_) => Some(0),
        };
        Ok((Some(crate::storage::board_version(raw)), readers))
    }

    /// Returns the thread title that a join request shows to the owner.
    async fn authorize_board(
        &self,
        id: &str,
        stored: Option<&Board>,
        action: &Action,
        caller: Option<&Caller>,
    ) -> Result<String> {
        let data = self.data.lock().await;
        let t = data
            .threads
            .get(id)
            .filter(|t| t.meta.fields["archived"] != true)
            .ok_or(DENIED)?;
        if let Some(c) = caller {
            if c.id != id {
                return Err(DENIED.into());
            }
            c.check(&data)?;
            let permission = stored.ok_or(DENIED)?.agent;
            match action {
                Action::Read { .. } if permission != Access::Off => (),
                Action::Save { .. } if permission == Access::Edit => c.check_write(&data)?,
                _ => return Err(DENIED.into()),
            }
        }
        Ok(t.meta.fields["title"]
            .as_str()
            .unwrap_or("Untitled")
            .chars()
            .take(120)
            .collect())
    }

    pub(super) async fn board(
        &self,
        id: &str,
        action: Action,
        caller: Option<&Caller>,
    ) -> Result<BoardView> {
        // Reserve the empty slot before reading it. Otherwise two joins can
        // reach different owners before one loses the local database write.
        // Dropping the claim releases it even if the viewer disconnects.
        let _claim = if matches!(action, Action::Join { .. } | Action::Publish { .. }) {
            let mut data = self.data.lock().await;
            let thread = data.threads.get_mut(id).ok_or(DENIED)?;
            if thread.board_binding.upgrade().is_some() {
                return Err(STALE.into());
            }
            let claim = Arc::new(());
            // Protect the thread before the first asynchronous join or publish.
            thread.unused_side_chat_owner = std::sync::Weak::new();
            thread.board_binding = Arc::downgrade(&claim);
            Some(claim)
        } else {
            None
        };
        for _ in 0..ATTEMPTS {
            let stored = self.load_board(id).await?;
            let title = self
                .authorize_board(id, stored.as_ref(), &action, caller)
                .await?;
            let Some(mut row) = stored else {
                return self.open_board(id, title, action).await;
            };
            if matches!(row.content, Content::Remote { .. }) {
                return self.joined_board(id, row, action, caller).await;
            }
            if let Action::Read { known } = &action {
                return row.local(known.as_deref());
            }
            let old = row.version.clone();
            row.change(&action)?;
            let stored = if let Some(c) = caller {
                let data = self.data.lock().await;
                c.check_write(&data)?;
                self.store_board(id, Some(old), Some(&row)).await?
            } else {
                self.store_board(id, Some(old), Some(&row)).await?
            };
            if stored {
                let saved = matches!(action, Action::Save { .. });
                return row.local(saved.then_some(row.version.as_str()));
            }
        }
        Err(STALE.into())
    }

    async fn open_board(&self, id: &str, title: String, action: Action) -> Result<BoardView> {
        match action {
            Action::Read { .. } => Ok(empty()),
            Action::Publish { elements } => {
                validate(&elements)?;
                let row = Board::new(Content::Local {
                    elements,
                    grants: vec![],
                });
                if !self.store_board(id, None, Some(&row)).await? {
                    return Err(STALE.into());
                }
                row.local(None)
            }
            Action::Join {
                host,
                revision,
                thread,
            } => {
                let request = uuid();
                let peer = BoardPeer {
                    owner: thread.clone(),
                    thread: id.into(),
                    id: request.clone(),
                    action: Peer::Request { title },
                };
                let view = self
                    .remote_board(&host, Some(&revision), peer, None, None)
                    .await?;
                if view.state != State::Pending {
                    return Err(DENIED.into());
                }
                let row = Board::new(Content::Remote {
                    host,
                    owner: thread,
                    id: request,
                });
                if !self.store_board(id, None, Some(&row)).await? {
                    return Err(STALE.into());
                }
                Ok(row.joined(view))
            }
            _ => Err(STALE.into()),
        }
    }

    async fn joined_board(
        &self,
        id: &str,
        mut row: Board,
        action: Action,
        caller: Option<&Caller>,
    ) -> Result<BoardView> {
        let Content::Remote {
            host,
            owner,
            id: request,
        } = &row.content
        else {
            return Err(DENIED.into());
        };
        let old = row.version.clone();
        let peer = |action| BoardPeer {
            owner: owner.clone(),
            thread: id.into(),
            id: request.clone(),
            action,
        };
        // Joining again starts a new version, so an old revision cannot reach it.
        let suffix = |revision: &str| {
            revision
                .split_once(':')
                .filter(|(own, _)| drawing(own) == drawing(&old))
                .map(|(_, rest)| rest.to_owned())
                .ok_or(STALE)
        };
        let mut set_agent = None;
        let op = match action {
            Action::Leave { revision } => {
                suffix(&revision)?;
                let leave = peer(Peer::Leave);
                for _ in 0..ATTEMPTS {
                    let current = self.bound(id, &old, false).await?;
                    if self.store_board(id, Some(current.version), None).await? {
                        // Local access ends even if the owner is offline. A delayed
                        // withdrawal names this request and cannot revoke a rejoin.
                        let _ = self.remote_board(host, None, leave, None, None).await;
                        return Ok(empty());
                    }
                }
                return Err(STALE.into());
            }
            Action::Read { known } => Peer::Read {
                known: known.and_then(|s| suffix(&s).ok()).unwrap_or_default(),
            },
            Action::Save { revision, elements } => {
                validate(&elements)?;
                Peer::Save {
                    revision: suffix(&revision)?,
                    elements,
                }
            }
            Action::Agent { revision, access } => {
                let remote = suffix(&revision)?;
                if access != Access::Off && !revision.starts_with(&format!("{old}:")) {
                    return Err(STALE.into());
                }
                set_agent = Some((remote, access));
                Peer::Read {
                    known: String::new(),
                }
            }
            _ => return Err(DENIED.into()),
        };
        let reading = matches!(op, Peer::Read { .. });
        let ending = set_agent
            .as_ref()
            .is_none_or(|(_, access)| *access == Access::Off);
        let view = match self
            .remote_board(host, None, peer(op), caller, Some(&old))
            .await
        {
            Ok(view) => view,
            Err(error) => match error.downcast_ref::<Lost>() {
                Some(Lost(loss, _)) if caller.is_none() && reading && ending => BoardView {
                    state: State::Unavailable,
                    lost: Some(*loss),
                    ..empty()
                },
                _ => return Err(error),
            },
        };
        if let Some((revision, access)) = set_agent {
            if access != Access::Off {
                if permissions(&revision) != permissions(&view.revision) {
                    return Err(STALE.into());
                }
                if view.state != State::Shared {
                    return Err(DENIED.into());
                }
                if access == Access::Edit && view.access != Access::Edit {
                    return Err(EDIT.into());
                }
            }
            row.agent = access;
            row.version = regranted(&old);
            if !self.store_board(id, Some(old), Some(&row)).await? {
                return Err(STALE.into());
            }
        } else {
            row = self.bound(id, &old, caller.is_some()).await?;
        }
        if let Some(c) = caller {
            c.check(&*self.data.lock().await)?;
        }
        Ok(row.joined(view))
    }

    pub(super) async fn peer_board(
        &self,
        link: &str,
        host: String,
        peer: BoardPeer,
        revoked: &super::watch::Receiver<bool>,
    ) -> Result<BoardView> {
        for _ in 0..ATTEMPTS {
            let stored = self.load_board(&peer.owner).await.map_err(|_| UNREADABLE)?;
            if !self
                .data
                .lock()
                .await
                .threads
                .get(&peer.owner)
                .is_some_and(|t| t.composer.is_none() && t.meta.fields["archived"] != true)
            {
                return Err(DENIED.into());
            }
            // Only a control link requesting an active thread can learn this result.
            if matches!(peer.action, Peer::Request { .. })
                && !matches!(
                    stored.as_ref().map(|b| &b.content),
                    Some(Content::Local { .. })
                )
            {
                return Err(MissingBoard.into());
            }
            let mut row = stored.ok_or(DENIED)?;
            let old = row.version.clone();
            let access = row.answer(link, &host, &peer)?;
            if *revoked.borrow() {
                return Err(DENIED.into());
            }
            if row.version != old {
                if !self
                    .store_board(&peer.owner, Some(old.clone()), Some(&row))
                    .await
                    .map_err(|_| UNREADABLE)?
                {
                    continue;
                }
                // The link can end between the check and the write.
                if *revoked.borrow() {
                    self.end_board_links(Some(link)).await;
                    return Err(DENIED.into());
                }
            }
            let send = access != Access::Off
                && matches!(&peer.action, Peer::Read { known } if *known != old);
            let Content::Local { elements, .. } = row.content else {
                return Err(DENIED.into());
            };
            return Ok(BoardView {
                drawing: drawing(&row.version).to_owned(),
                revision: row.version,
                access,
                state: if access == Access::Off {
                    State::Pending
                } else {
                    State::Shared
                },
                elements: send.then_some(elements),
                ..empty()
            });
        }
        Err(STALE.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn permission_changes_keep_the_drawing_of_old_and_new_boards() {
        let old = "6f1c";
        let granted = regranted(old);
        assert_eq!(granted, "6f1c.1");
        assert_eq!(regranted(&granted), "6f1c.2");
        assert!(same_drawing(old, &granted));
        let drawn = redrawn(&granted);
        assert!(!same_drawing(&granted, &drawn));
        assert_eq!(
            permissions(&drawn),
            1,
            "A save must not hide a permission change"
        );
        assert!(same_drawing("a.4:b", "a:b.2"));
        assert!(
            !same_drawing("a:b", "c:b"),
            "A new request needs its own revision"
        );
    }

    #[test]
    fn a_refused_drawing_names_the_shape_and_the_reason() {
        let shape = |extra: Value| {
            let mut e = json!({"id":"a","type":"rectangle","x":12,"y":40,"width":5,"height":5});
            crate::runtime::merge(&mut e, &extra);
            e
        };
        let error = |elements: Vec<Value>| {
            validate(&elements)
                .err()
                .map(|e| e.to_string())
                .unwrap_or_default()
        };
        assert_eq!(error(vec![shape(json!({}))]), "");
        for (extra, expected) in [
            (
                json!({"link":"https://example.org"}),
                "The rectangle at 12, 40 has a link.",
            ),
            (
                json!({"type":"frame"}),
                "The frame at 12, 40 cannot be shared.",
            ),
            (json!({"frameId":"b"}), "belongs to a frame."),
            // The limit counts bytes, as earlier versions do.
            (
                json!({"type":"text","text":"é".repeat(TEXT / 2 + 1)}),
                "is too long.",
            ),
            (json!({"x":"left"}), "The rectangle has invalid"),
        ] {
            let message = error(vec![shape(extra)]);
            assert!(message.contains(expected), "{message}");
        }
        let many = (0..=SHAPES).map(|i| shape(json!({"id":i.to_string()})));
        assert!(error(many.collect()).contains("2001 shapes"));
        assert!(error(vec![shape(json!({})), shape(json!({}))]).contains("same ID"));
        let points = vec![json!([0.123_456_789, 0.123_456_789]); TEXT];
        let strokes =
            (0..3).map(|i| shape(json!({"id":i.to_string(),"type":"line","points":points})));
        assert!(error(strokes.collect()).contains("2 MiB"));
    }
}
