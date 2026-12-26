//! The owning thread stores one scene. A joining thread stores only its address
//! and its own agent permission. Drawings never enter session or list snapshots.
use super::{Arc, Hub, ReadBoard, Result, Value, WriteBoard, agent_tools::Caller, uuid};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tuki_protocol::{
    BoardAccess as Access, BoardAction as Action, BoardPeer, BoardPeerAction as Peer, BoardRequest,
    BoardState as State, BoardView,
};

pub(super) const STALE: &str = "Whiteboard changed. Read it again before editing.";
pub(super) const DENIED: &str = "Whiteboard access ended or unavailable.";
const EDIT: &str = "This thread cannot edit this whiteboard.";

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
        access: Access::Off,
        agent: Access::Off,
        requests: vec![],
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

pub(super) fn validate(elements: &[Value]) -> Result<()> {
    let mut ids = HashSet::new();
    let valid = elements.len() <= 2000
        && serde_json::to_vec(elements)?.len() <= 2 * 1024 * 1024
        && elements.iter().all(|e| {
            fields(e)
                && matches!(
                    e["type"].as_str(),
                    Some(
                        "rectangle"
                            | "ellipse"
                            | "diamond"
                            | "line"
                            | "arrow"
                            | "freedraw"
                            | "text"
                    )
                )
                && e["id"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty() && s.len() <= 128 && ids.insert(s))
                && ["x", "y", "width", "height"]
                    .iter()
                    .all(|k| e[k].as_f64().is_some_and(|n| n.abs() <= 1_000_000.))
                && e["isDeleted"] != true
                && (e["type"] != "text" || e["text"].is_string())
                && (!matches!(e["type"].as_str(), Some("arrow" | "line" | "freedraw"))
                    || e["points"].is_array())
                && (e["type"] != "freedraw" || e["pressures"].is_array())
        });
    if !valid
        || elements.iter().any(|e| {
            let mut safe = e.clone();
            super::agent_tools::secrets::redact(&mut safe);
            safe != *e
        })
    {
        return Err("Invalid or oversized whiteboard.".into());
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
        Ok(BoardView {
            state: State::Owner,
            revision: self.version.clone(),
            access: Access::Edit,
            agent: self.agent,
            requests: grants.iter().map(|g| g.request.clone()).collect(),
            elements: (known != Some(&self.version)).then(|| elements.clone()),
        })
    }
}

impl Hub {
    async fn load_board(&self, id: &str) -> Result<Option<Board>> {
        Ok(serde_json::from_value(
            self.store.run(ReadBoard { thread: id.into() }).await?,
        )?)
    }
    pub(super) async fn check_board_version(&self, thread: &str, expected: &str) -> Result<()> {
        if self
            .load_board(thread)
            .await?
            .is_none_or(|row| row.version != expected)
        {
            return Err(STALE.into());
        }
        Ok(())
    }
    async fn store_board(
        &self,
        id: &str,
        previous: Option<String>,
        row: Option<&Board>,
    ) -> Result<()> {
        let board = row.map(serde_json::to_value).transpose()?;
        if self
            .store
            .run(WriteBoard {
                thread: id.into(),
                previous,
                board,
            })
            .await?
            != true
        {
            return Err(STALE.into());
        }
        Ok(())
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
            thread.board_binding = Arc::downgrade(&claim);
            Some(claim)
        } else {
            None
        };
        let stored = self.load_board(id).await?;
        let writing = matches!(action, Action::Save { .. });
        let title = {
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
                let permission = stored.as_ref().ok_or(DENIED)?.agent;
                match action {
                    Action::Read { .. } if permission != Access::Off => (),
                    Action::Save { .. } if permission == Access::Edit => c.check_write(&data)?,
                    _ => return Err(DENIED.into()),
                }
            }
            t.meta.fields["title"]
                .as_str()
                .unwrap_or("Untitled")
                .chars()
                .take(120)
                .collect::<String>()
        };
        let Some(mut row) = stored else {
            return match action {
                Action::Read { .. } => Ok(empty()),
                Action::Publish { elements } => {
                    validate(&elements)?;
                    let row = Board::new(Content::Local {
                        elements,
                        grants: vec![],
                    });
                    self.store_board(id, None, Some(&row)).await?;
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
                    let mut view = self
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
                    self.store_board(id, None, Some(&row)).await?;
                    view.revision = format!("{}:{}", row.version, view.revision);
                    Ok(view)
                }
                _ => Err(STALE.into()),
            };
        };
        let old = row.version.clone();
        if let Action::Leave { revision } = &action {
            let Content::Remote {
                host,
                owner,
                id: request,
            } = row.content
            else {
                return Err(STALE.into());
            };
            if revision.split(':').next() != Some(old.as_str()) {
                return Err(STALE.into());
            }
            self.store_board(id, Some(old), None).await?;
            // Local access ends even if the owner is offline. A delayed withdrawal
            // names this exact request and cannot revoke a later rejoin.
            let peer = BoardPeer {
                owner,
                thread: id.into(),
                id: request,
                action: Peer::Leave,
            };
            let _ = self.remote_board(&host, None, peer, None, None).await;
            return Ok(empty());
        }
        if let Content::Remote {
            host,
            owner,
            id: request,
        } = &row.content
        {
            let suffix = |s: &str| {
                s.strip_prefix(&format!("{old}:"))
                    .map(str::to_owned)
                    .ok_or(STALE)
            };
            let mut set_agent = None;
            let op = match action {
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
                    set_agent = Some((suffix(&revision)?, access));
                    Peer::Read {
                        known: String::new(),
                    }
                }
                _ => return Err(DENIED.into()),
            };
            let peer = BoardPeer {
                owner: owner.clone(),
                thread: id.into(),
                id: request.clone(),
                action: op,
            };
            let reading = matches!(peer.action, Peer::Read { .. });
            let mut view = match self
                .remote_board(host, None, peer, caller, Some(&old))
                .await
            {
                Ok(view) => view,
                Err(_)
                    if caller.is_none()
                        && reading
                        && set_agent
                            .as_ref()
                            .is_none_or(|(_, access)| *access == Access::Off) =>
                {
                    BoardView {
                        state: State::Unavailable,
                        revision: set_agent
                            .as_ref()
                            .map(|(r, _)| r.clone())
                            .unwrap_or_default(),
                        ..empty()
                    }
                }
                Err(error) => return Err(error),
            };
            if let Some((revision, access)) = set_agent {
                if access != Access::Off && revision != view.revision {
                    return Err(STALE.into());
                }
                if access != Access::Off && view.state != State::Shared {
                    return Err(DENIED.into());
                }
                if access == Access::Edit && view.access != Access::Edit {
                    return Err(EDIT.into());
                }
                row.agent = access;
                row.version = uuid();
                self.store_board(id, Some(old), Some(&row)).await?;
            } else {
                self.check_board_version(id, &old).await?;
            }
            if let Some(c) = caller {
                c.check(&*self.data.lock().await)?;
            }
            view.revision = format!("{}:{}", row.version, view.revision);
            view.agent = row.agent;
            return Ok(view);
        }
        let Content::Local { elements, grants } = &mut row.content else {
            unreachable!()
        };
        let expected = match action {
            Action::Read { known } => return row.local(known.as_deref()),
            Action::Grant {
                id,
                revision,
                access,
            } => {
                let index = grants
                    .iter()
                    .position(|g| g.request.id == id)
                    .ok_or(DENIED)?;
                if access == Access::Off {
                    grants.remove(index);
                } else {
                    grants[index].request.access = access;
                }
                revision
            }
            Action::Agent { revision, access } => {
                row.agent = access;
                revision
            }
            Action::Save {
                revision,
                elements: next,
            } => {
                validate(&next)?;
                *elements = next;
                revision
            }
            _ => return Err(STALE.into()),
        };
        if expected != old {
            return Err(STALE.into());
        }
        row.version = uuid();
        if let Some(c) = caller {
            let data = self.data.lock().await;
            c.check_write(&data)?;
            self.store_board(id, Some(old), Some(&row)).await?;
        } else {
            self.store_board(id, Some(old), Some(&row)).await?;
        }
        row.local(writing.then_some(row.version.as_str()))
    }

    pub(super) async fn peer_board(
        &self,
        link: &str,
        host: String,
        peer: BoardPeer,
        revoked: &super::watch::Receiver<bool>,
    ) -> Result<BoardView> {
        let mut row = self.load_board(&peer.owner).await?.ok_or(DENIED)?;
        let Content::Local { elements, grants } = &mut row.content else {
            return Err(DENIED.into());
        };
        if !self
            .data
            .lock()
            .await
            .threads
            .get(&peer.owner)
            .is_some_and(|t| t.meta.fields["archived"] != true)
            || *revoked.borrow()
        {
            return Err(DENIED.into());
        }
        let old = row.version.clone();
        let mut changed = false;
        let mut send = false;
        let access = if let Peer::Request { title } = peer.action {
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
            if grants.len() >= 64 {
                return Err(DENIED.into());
            }
            grants.push(Grant {
                link: link.to_owned(),
                request: BoardRequest {
                    id: peer.id,
                    host,
                    title,
                    thread: peer.thread,
                    access: Access::Off,
                },
            });
            changed = true;
            Access::Off
        } else if matches!(peer.action, Peer::Leave) {
            let pos = grants
                .iter()
                .position(|g| {
                    g.link == link && g.request.thread == peer.thread && g.request.id == peer.id
                })
                .ok_or(DENIED)?;
            grants.remove(pos);
            changed = true;
            Access::Off
        } else {
            let grant = grants
                .iter()
                .find(|g| {
                    g.link == link && g.request.thread == peer.thread && g.request.id == peer.id
                })
                .ok_or(DENIED)?;
            let access = grant.request.access;
            match peer.action {
                Peer::Read { known } => send = known != old && access != Access::Off,
                Peer::Save {
                    revision,
                    elements: next,
                } => {
                    if access != Access::Edit {
                        return Err(EDIT.into());
                    }
                    if revision != old {
                        return Err(STALE.into());
                    }
                    validate(&next)?;
                    *elements = next;
                    changed = true;
                }
                Peer::Request { .. } | Peer::Leave => unreachable!(),
            }
            access
        };
        if *revoked.borrow() {
            return Err(DENIED.into());
        }
        if changed {
            row.version = uuid();
            self.store_board(&peer.owner, Some(old), Some(&row)).await?;
        }
        let Content::Local { elements, .. } = row.content else {
            unreachable!()
        };
        Ok(BoardView {
            revision: row.version,
            access,
            state: if access == Access::Off {
                State::Pending
            } else {
                State::Shared
            },
            elements: send.then_some(elements),
            ..empty()
        })
    }
}
