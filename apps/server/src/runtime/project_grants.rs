//! Saved decisions narrow an existing live grant. Callers must check their
//! session, mode and target under the same lock as the protected operation.
use super::{Data, Result, Store, Thread, Value, json, uuid};
use serde::{Deserialize, Serialize};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Operation {
    Message {
        target: String,
        recipient: String,
        installation: (Value, Option<u64>),
    },
    Site {
        origin: String,
        action: tuki_protocol::SiteOperation,
    },
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Scope {
    project: String,
    provider: String,
    installation: (Value, Option<u64>),
    operation: Operation,
}

impl Scope {
    pub(super) fn matches(&self, data: &Data, thread: &Thread) -> bool {
        data.project_scope(thread, self.operation.clone()).as_ref() == Some(self)
    }
}

impl Data {
    pub(super) fn project_scope(&self, source: &Thread, operation: Operation) -> Option<Scope> {
        if source.previous_account_generation == Some(source.generation) {
            return None;
        }
        if let Operation::Message {
            target,
            recipient,
            installation,
        } = &operation
        {
            let dest = self.threads.get(target)?;
            if dest.previous_account_generation == Some(dest.generation)
                || dest.meta.provider != *recipient
                || dest.meta.workspace != source.meta.workspace
                || self.account_revision(recipient) != *installation
            {
                return None;
            }
        }
        let project = self.worktree_project(&source.meta.workspace).ok()?;
        Some(Scope {
            project: project.into(),
            provider: source.meta.provider.clone(),
            installation: self.account_revision(&source.meta.provider),
            operation,
        })
    }

    pub(super) fn has_grant(&self, scope: &Scope) -> bool {
        self.saved_decision(scope)
            .is_some_and(|(_, allowed)| allowed)
    }

    pub(super) fn saved_decision(&self, scope: &Scope) -> Option<(&str, bool)> {
        let key = json!(scope);
        let row = self.preferences["projectGrants"]
            .as_array()?
            .iter()
            .find(|row| row["scope"] == key)?;
        Some((row["id"].as_str()?, row["allowed"].as_bool()?))
    }

    pub(super) async fn remember_grant(
        &mut self,
        store: &Store,
        scope: Scope,
        allowed: bool,
    ) -> Result<String> {
        if self.saved_decision(&scope).is_some() {
            return Err("The saved decision changed. Review it again.".into());
        }
        let mut prefs = self.preferences.clone();
        if prefs["projectGrants"].is_null() {
            prefs["projectGrants"] = json!([]);
        }
        let rows = prefs["projectGrants"]
            .as_array_mut()
            .ok_or("Invalid saved approvals.")?;
        if rows.len() >= 256 {
            return Err("Revoke a saved approval before adding another.".into());
        }
        let id = uuid();
        rows.push(json!({"id":id, "scope":scope, "allowed":allowed}));
        self.save_preferences(store, prefs).await?;
        Ok(id)
    }

    pub(super) async fn revoke_grant(&mut self, store: &Store, id: &str) -> Result<()> {
        let mut prefs = self.preferences.clone();
        let rows = prefs["projectGrants"]
            .as_array_mut()
            .ok_or("Approval already removed.")?;
        let index = rows
            .iter()
            .position(|row| row["id"] == id)
            .ok_or("Approval already removed.")?;
        rows.remove(index);
        self.save_preferences(store, prefs).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_live_session_from_a_previous_account_cannot_use_the_new_accounts_approval() {
        let mut data = Data::default();
        data.projects.push("project".into());
        data.folders.push(tuki_protocol::ProjectFolder {
            id: Some(uuid()),
            root: "project".into(),
            name: "Project".into(),
            primary: true,
            kind: tuki_protocol::ProjectFolderKind::External,
        });
        for id in ["first", "second"] {
            data.threads.insert(
                id.into(),
                Thread::new(
                    json!({
                        "id":id,"workspace":"project","provider":"claude"
                    }),
                    vec![],
                    Value::Null,
                )
                .unwrap(),
            );
        }
        let site = Operation::Site {
            origin: "https://example.org".into(),
            action: tuki_protocol::SiteOperation::Visit,
        };
        let message = Operation::Message {
            target: "first".into(),
            recipient: "claude".into(),
            installation: data.account_revision("claude"),
        };
        let scope = data
            .project_scope(&data.threads["second"], site.clone())
            .unwrap();
        assert!(
            data.project_scope(&data.threads["second"], message.clone())
                .is_some()
        );
        let old = data.threads.get_mut("first").unwrap();
        old.previous_account_generation = Some(old.generation);
        assert!(!scope.matches(&data, &data.threads["first"]));
        assert!(scope.matches(&data, &data.threads["second"]));
        assert!(
            data.project_scope(&data.threads["second"], message.clone())
                .is_none()
        );
        data.threads.get_mut("first").unwrap().generation += 1;
        assert!(
            data.project_scope(&data.threads["second"], message)
                .is_some()
        );
    }
}
