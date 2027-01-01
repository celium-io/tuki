//! Host settings and project registration. Only declared fields cross the MCP boundary.
use super::{Arc, Caller, Data, HashMap, Hub, Result, Value, json, preferences, projects, tool};
use preferences::{BUILT_INS, check_theme, normalize_theme_id};
use serde::Deserialize;
use std::path::{Component, Path};
use tuki_protocol::{PreferencePatch, project_override};

const MAX_THEMES: usize = 32;

pub(super) fn definitions() -> Vec<Value> {
    let theme = json!({"type":"string","pattern":"^[a-z][a-z0-9-]{0,39}$"});
    let color = json!({"type":"string","pattern":"^#[0-9A-Fa-f]{6}$"});
    let root = json!({"type":"string","minLength":1,"maxLength":4096,"description":"Absolute project folder path."});
    let project = json!({"root": root});
    vec![
        tool(
            "tuki_theme_read",
            "List the active theme, built-ins and saved custom palettes.",
            json!({}),
            &[],
        ),
        tool(
            "tuki_theme_set",
            "Switch to a saved theme, or supply colors to create or replace a custom theme and apply it to all viewers. Colors use #RRGGBB. New palettes default to dark.",
            json!({
                "theme":theme, "appearance":{"enum":["dark","light"]},
                "colors":{"type":"object","additionalProperties":false,"required":["accent"],"properties":{
                    "accent":color,"background":color,"foreground":color,"surface":color,
                    "raised":color,"hover":color,"border":color,"muted":color,"orange":color,"lime":color
                }}
            }),
            &["theme"],
        ),
        tool(
            "tuki_settings_read",
            "Read the host theme, chat font size, send shortcut and default agent.",
            json!({}),
            &[],
        ),
        tool(
            "tuki_settings_update",
            "Change only the specified shared settings. Provider changes apply to new threads.",
            json!({
                "theme":theme,"fontSize":{"type":"integer","minimum":12,"maximum":22},
                "sendKey":{"enum":["enter","mod-enter"]},"provider":{"type":"string","minLength":1}
            }),
            &[],
        ),
        tool(
            "tuki_project_list",
            "List registered folders, titles, default agents and thread counts.",
            json!({}),
            &[],
        ),
        tool(
            "tuki_project_read",
            "Read one registered project's settings.",
            project.clone(),
            &["root"],
        ),
        tool(
            "tuki_project_create",
            "Register an existing local directory. Does not create files or start a thread.",
            project.clone(),
            &["root"],
        ),
        tool(
            "tuki_project_update",
            "Set a project title, icon (emoji or monogram) or default agent. Pass null to reset a field.",
            json!({
                "root":root,"title":{"type":["string","null"],"minLength":1,"maxLength":100},
                "icon":{"type":["string","null"],"minLength":1,"maxLength":4},
                "provider":{"type":["string","null"],"minLength":1}
            }),
            &["root"],
        ),
        tool(
            "tuki_project_delete",
            "Unregister an empty project. The startup folder and projects with any threads are protected. Files stay intact.",
            project,
            &["root"],
        ),
    ]
}

#[derive(Deserialize)]
#[serde(tag = "tool", content = "args", rename_all = "snake_case")]
enum Action {
    ThemeRead {},
    ThemeSet {
        theme: String,
        appearance: Option<String>,
        colors: Option<HashMap<String, String>>,
    },
    SettingsRead {},
    SettingsUpdate(PreferencePatch),
    ProjectList {},
    ProjectRead {
        root: String,
    },
    ProjectCreate {
        root: String,
    },
    ProjectUpdate {
        root: String,
        #[serde(default, deserialize_with = "project_override")]
        title: Option<Option<String>>,
        #[serde(default, deserialize_with = "project_override")]
        icon: Option<Option<String>>,
        #[serde(default, deserialize_with = "project_override")]
        provider: Option<Option<String>>,
    },
    ProjectDelete {
        root: String,
    },
}

fn themes(prefs: &Value) -> Value {
    json!({"theme":prefs["theme"],"builtIn":BUILT_INS,
        "customThemes":prefs.get("customThemes").cloned().unwrap_or_else(|| json!({}))})
}

fn settings(prefs: &Value) -> Value {
    json!({"theme":prefs["theme"],"fontSize":prefs["fontSize"],"sendKey":prefs["sendKey"],"provider":prefs["provider"]})
}

fn project(d: &Data, prefs: &Value, root: &str) -> Value {
    let title = prefs["projectTitles"][root].as_str().or_else(|| {
        let main = d.primary_folder(root)?;
        Some(
            prefs["projectTitles"][&main.root]
                .as_str()
                .unwrap_or(&main.name),
        )
    });
    json!({
        "root":root,"title":title,"icon":prefs["projectIcons"][root],
        "provider":d.thread_defaults(root, prefs).0,"inheritsProvider":prefs["overrides"][root].is_null(),
        "threadCount":d.threads.values().filter(|t| t.meta.workspace==root).count()
    })
}

fn set_theme(
    prefs: &mut Value,
    mut theme: String,
    appearance: Option<String>,
    colors: Option<HashMap<String, String>>,
) -> Result<()> {
    normalize_theme_id(&mut theme);
    if let Some(colors) = colors {
        if BUILT_INS.contains(&theme.as_str()) {
            return Err("Choose a new name. Built-in themes cannot be overwritten.".into());
        }
        let saved = &prefs["customThemes"];
        if saved.get(&theme).is_none() && saved.as_object().is_some_and(|m| m.len() >= MAX_THEMES) {
            return Err("There are already 32 custom themes. Replace one by name.".into());
        }
        prefs["customThemes"][&theme] =
            json!({"appearance":appearance.as_deref().unwrap_or("dark"),"colors":colors});
    } else if appearance.is_some() {
        return Err("Appearance requires colors for a custom theme.".into());
    }
    check_theme(prefs, &theme)?;
    prefs["theme"] = json!(theme);
    Ok(())
}

pub(super) async fn call(
    hub: &Arc<Hub>,
    caller: &Caller,
    name: &str,
    args: Value,
) -> Result<Value> {
    let mut action: Action = serde_json::from_value(
        json!({"tool":name.strip_prefix("tuki_").ok_or("Invalid tool name")?,"args":args}),
    )?;
    let mut d = if let Action::ProjectCreate { root } = &mut action {
        let path = Path::new(root.as_str());
        // On Windows, reject network and device paths before probing the filesystem.
        let unsupported_prefix = matches!(
            path.components().next(),
            Some(Component::Prefix(prefix)) if !matches!(prefix.kind(), std::path::Prefix::Disk(_))
        );
        if !path.is_absolute()
            || unsupported_prefix
            || root.starts_with("//")
            || path.components().any(|c| c == Component::ParentDir)
            || !tokio::fs::metadata(path).await.is_ok_and(|m| m.is_dir())
        {
            return Err("Choose an existing absolute local folder.".into());
        }
        let real = projects::external_path(root).await?;
        let (data, saved) = hub.resolve_external_root(root.clone(), real).await?;
        *root = saved;
        data
    } else {
        hub.data.lock().await
    };
    caller.check(&d)?;
    let mut prefs;
    let reply = match action {
        Action::ThemeRead {} => return Ok(themes(&d.preferences)),
        Action::ThemeSet {
            theme,
            appearance,
            colors,
        } => {
            prefs = d.preferences.clone();
            set_theme(&mut prefs, theme, appearance, colors)?;
            themes(&prefs)
        }
        Action::SettingsRead {} => return Ok(settings(&d.preferences)),
        Action::SettingsUpdate(patch) => {
            if patch.lab_apps.is_some()
                || patch.lab_contexts.is_some()
                || patch.lab_thread_profiler.is_some()
                || patch.lab_pinned_phrases.is_some()
                || patch.lab_home.is_some()
                || patch.lab_scheduled_tasks.is_some()
                || patch.lab_workflows.is_some()
            {
                return Err("Only viewers can change Lab features.".into());
            }
            if patch.home_layout.is_some() || patch.expected_home_layout.is_some() {
                return Err("Only viewers can arrange Home.".into());
            }
            if patch.open_links_externally.is_some() {
                return Err("Only viewers can choose where links open.".into());
            }
            if patch.default_model.is_some() {
                return Err("Only viewers can choose a default model.".into());
            }
            if patch.prompt_suggestions.is_some() || patch.git_suggestions.is_some() {
                return Err("Only viewers can choose where prompt suggestions come from.".into());
            }
            if patch.steer_while_busy.is_some() {
                return Err("Only viewers can choose how to send follow-ups.".into());
            }
            if patch.auto_resume.is_some()
                || patch.settle_idle_days.is_some()
                || patch.settle_closed_pulls.is_some()
                || patch.default_browser_access.is_some()
                || patch.default_workspace_tools.is_some()
                || patch.agent_messages.is_some()
            {
                return Err("Only viewers can change automatic recovery or agent access.".into());
            }
            let same_provider = patch
                .provider
                .as_deref()
                .is_some_and(|id| d.preferences["provider"] == id);
            prefs = d.patched_preferences(patch)?;
            if same_provider && d.preferences["defaultModel"].is_string() {
                prefs["defaultModel"] = d.preferences["defaultModel"].clone();
            }
            settings(&prefs)
        }
        Action::ProjectList {} => {
            return Ok(
                json!({"projects":d.projects.iter().filter(|root| !d.is_scratch(root)).map(|root| project(&d, &d.preferences, root)).collect::<Vec<_>>()}),
            );
        }
        Action::ProjectRead { root } => {
            d.check_project(&root)?;
            return Ok(project(&d, &d.preferences, &root));
        }
        Action::ProjectCreate { root } => {
            d.check_removal(&root)?;
            if d.projects.iter().any(|p| Path::new(p) == Path::new(&root)) {
                return Err("Project is already registered.".into());
            }
            d.register_external(&hub.store, root.clone()).await?;
            hub.refresh_worktree_branches(&d, Some(&root));
            hub.notify();
            return Ok(project(&d, &d.preferences, &root));
        }
        Action::ProjectUpdate {
            root,
            title,
            icon,
            provider,
        } => {
            prefs = d.patched_project_preferences(&root, title, icon, provider)?;
            project(&d, &prefs, &root)
        }
        Action::ProjectDelete { root } => {
            d.check_project(&root)?;
            if d.managed_worktrees.contains(&root) {
                return Err("Remove a managed checkout in Git worktrees.".into());
            }
            if d.workflows.values().any(|w| w.root == root) {
                return Err("Projects with workflows cannot be removed.".into());
            }
            if d.schedules.values().any(|s| s.spec.root == root) {
                return Err("Projects with scheduled tasks cannot be removed.".into());
            }
            if hub.app.workspace == Path::new(&root)
                || d.threads.values().any(|t| t.meta.workspace == root)
            {
                return Err(
                    "The startup project and projects with threads cannot be removed.".into(),
                );
            }
            d.check_setup_removal(|folder| folder == root)?;
            d.unregister_project(&hub.store, &root, false).await?;
            hub.notify();
            return Ok(json!({"removed":root}));
        }
    };
    d.record_agent_settings(&mut prefs, caller)?;
    d.save_preferences(&hub.store, prefs).await?;
    hub.notify();
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{Preferences, SavePreferences};
    use crate::storage::{Storage, sqlite::Sqlite};

    #[test]
    fn theme_replacement_and_failure_leave_other_preferences_intact() -> Result<()> {
        let mut prefs = json!({"theme":"light","fontSize":17,"overrides":{"test":"codex"}});
        let colors = HashMap::from([
            ("accent".to_owned(), "#7733ee".to_owned()),
            ("surface".to_owned(), "#fefefe".to_owned()),
        ]);
        assert_eq!(
            themes(&prefs)["builtIn"],
            json!(["tuki", "light", "system"])
        );
        for name in ["laser", "tuki"] {
            assert!(set_theme(&mut prefs, name.into(), None, Some(colors.clone())).is_err());
        }
        assert_eq!(prefs["theme"], "light");
        assert!(prefs.get("customThemes").is_none());
        set_theme(&mut prefs, "laser".into(), None, None)?;
        assert_eq!(themes(&prefs)["theme"], "tuki");
        assert!(set_theme(&mut prefs, "ocean".into(), None, None).is_err());
        assert_eq!(prefs["theme"], "tuki");
        set_theme(
            &mut prefs,
            "ocean".into(),
            Some("light".into()),
            Some(colors),
        )?;
        assert_eq!(
            themes(&prefs)["customThemes"]["ocean"]["appearance"],
            "light"
        );
        set_theme(
            &mut prefs,
            "ocean".into(),
            None,
            Some(HashMap::from([("accent".into(), "#00ccee".into())])),
        )?;
        set_theme(&mut prefs, "system".into(), None, None)?;
        set_theme(&mut prefs, "ocean".into(), None, None)?;
        let mut db = Sqlite::open(Path::new(":memory:"))?;
        db.execute(SavePreferences { value: prefs })?;
        let saved = db.execute(Preferences)?;
        assert_eq!(
            saved["customThemes"]["ocean"],
            json!({"colors":{"accent":"#00ccee"},"appearance":"dark"})
        );
        assert_eq!(saved["theme"], "ocean");
        assert_eq!(saved["fontSize"], 17);
        assert_eq!(saved["overrides"]["test"], "codex");
        Ok(())
    }

    #[test]
    fn project_omission_and_explicit_clear_are_distinct() -> Result<()> {
        let action: Action = serde_json::from_value(json!({
            "tool":"project_update","args":{"root":"project","provider":null}
        }))?;
        let Action::ProjectUpdate {
            root,
            title,
            icon,
            provider,
        } = action
        else {
            panic!("expected project_update")
        };
        let data = Data {
            projects: vec![root.clone()],
            preferences: json!({"projectTitles":{"project":"Keep"},"overrides":{"project":"codex","other":"claude"},"modelOverrides":{"project":"one","other":"two"}}),
            ..Default::default()
        };
        let prefs = data.patched_project_preferences(&root, title, icon, provider)?;
        assert_eq!(
            prefs,
            json!({"projectTitles":{"project":"Keep"},"overrides":{"other":"claude"},"modelOverrides":{"other":"two"}})
        );
        Ok(())
    }
}
