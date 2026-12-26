//! Contexts are a private, read-only projection of the selected conversation.
//! Re-discover on read so neither client paths nor a stale list authorize a file.
pub(super) mod discovery;

use super::{Hub, LabFeature, Result, Thread, accounts::ConfigFolder, agent_tools};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tuki_protocol::{AdvertisedSkill as Skill, ContextEntry, ContextPreview};

const CHANGED: &str = "This context is no longer available. Refresh the list.";

#[derive(PartialEq, Eq, serde::Serialize)]
struct Scope {
    thread_id: String,
    provider: String,
    root: String,
    // A reconnect without an advertised skill revision doesn't invalidate
    // local files, but must still invalidate in-flight I/O.
    #[serde(skip)]
    generation: u64,
    handoff: Option<i64>,
    revision: Option<String>,
    instructions: Option<(String, bool)>,
}

impl Thread {
    fn context_scope(&self) -> Scope {
        let setup = &self.meta.fields["setup"];
        Scope {
            thread_id: self.id(),
            provider: self.meta.provider.clone(),
            root: self.meta.workspace.clone(),
            generation: self.generation,
            handoff: self.handoff_position(),
            revision: self.chat.fields["contextRevision"]
                .as_str()
                .map(str::to_owned),
            instructions: setup["instructions"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .map(|text| (text.to_owned(), setup["replace"] == true)),
        }
    }
}

impl Scope {
    fn inspect(
        &self,
        skills: Option<&[Skill]>,
        id: Option<&str>,
        folders: &[ConfigFolder],
    ) -> Result<Value> {
        let mut catalog = discovery::discover(&self.provider, self.root.as_ref(), skills, folders);
        if let Some((_, replace)) = &self.instructions {
            catalog.instructions.insert(
                0,
                ContextEntry {
                    name: "Session instructions".into(),
                    source: "Session setup".into(),
                    description: if *replace {
                        "Configured to replace the agent’s default instructions."
                    } else {
                        "Configured to supplement the agent’s instructions."
                    }
                    .into(),
                    path: None,
                    resolved_path: None,
                    id: Some(String::new()),
                },
            );
        }
        let mut scope = Sha256::new();
        scope.update(serde_json::to_vec(self)?);
        for entry in catalog
            .skills
            .iter_mut()
            .chain(&mut catalog.instructions)
            .chain(&mut catalog.memory)
            .filter(|entry| entry.id.is_some())
        {
            let mut key = scope.clone();
            key.update(serde_json::to_vec(&entry)?);
            entry.id = Some(URL_SAFE_NO_PAD.encode(key.finalize()));
            if entry.id.as_deref() == id {
                let preview = if entry.path.is_some() {
                    discovery::read(entry)?
                } else {
                    let (text, _) = self.instructions.as_ref().ok_or(CHANGED)?;
                    ContextPreview {
                        text: text.clone(),
                        truncated: false,
                    }
                };
                return Ok(json!(preview));
            }
        }
        if id.is_some() {
            return Err(CHANGED.into());
        }
        Ok(json!(catalog))
    }
}

impl Hub {
    pub(super) async fn contexts(
        &self,
        selected: &str,
        thread_id: &str,
        provider: &str,
        id: Option<String>,
    ) -> Result<Value> {
        if selected != thread_id {
            return Err("Select this conversation first.".into());
        }
        let (scope, skills, folders) = {
            let data = self.data.lock().await;
            data.require_lab(LabFeature::Contexts)?;
            let thread = data.threads.get(thread_id).ok_or(CHANGED)?;
            if thread.meta.provider != provider {
                return Err("The agent changed. Refresh the list.".into());
            }
            data.check(&thread.meta.workspace)?;
            (
                thread.context_scope(),
                thread.chat.skills.clone(),
                data.config_folders(),
            )
        };
        let (scope, mut result) = tokio::task::spawn_blocking(move || -> Result<_> {
            let value = scope.inspect(skills.as_deref(), id.as_deref(), &folders)?;
            Ok((scope, value))
        })
        .await??;
        {
            let mut data = self.data.lock().await;
            data.require_lab(LabFeature::Contexts)?;
            if data.thread(thread_id)?.context_scope() != scope {
                return Err(CHANGED.into());
            }
        }
        agent_tools::secrets::redact(&mut result);
        Ok(result)
    }
}
