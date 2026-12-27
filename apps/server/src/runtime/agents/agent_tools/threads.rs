//! Workspace-scoped agent access. No viewer selection, draft or approval is borrowed.
use super::{Arc, Caller, Data, Hub, Result, Thread, Value, json, string, tool, validate_provider};
use crate::runtime::delegation::{
    Contract, Launch, Selection, Task, WaitMode, check_target, finished, start, task_thread,
};
use serde::Deserialize;
use tuki_protocol::{ConfigOption, ThreadStatus};

mod catalog;
mod history;

pub(super) use catalog::definitions;

#[derive(Deserialize)]
#[serde(
    tag = "name",
    content = "args",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
enum Action {
    TukiThreadOrganize {
        thread_id: String,
        revision: String,
        action: Organization,
    },
    TukiThreadList {
        limit: Option<usize>,
    },
    TukiThreadSearch {
        query: String,
        limit: Option<usize>,
    },
    TukiThreadRead {
        thread_id: String,
        limit: Option<usize>,
        before: Option<i64>,
    },
    #[serde(alias = "delegate_task")]
    TukiThreadLaunch(Launch),
    DelegateTasks {
        tasks: Vec<Launch>,
    },
    TaskGroupWait {
        group_id: String,
        #[serde(default)]
        agent_ids: Vec<String>,
        #[serde(default)]
        mode: WaitMode,
        timeout_ms: Option<u64>,
    },
    TaskAnswer {
        task_id: String,
        request_id: String,
        content: Value,
    },
    OrchestratorCapabilities {},
    TukiRemoteHosts {},
    TukiRunRemote(Box<tuki_protocol::RemoteRun>),
    TukiRemoteResult {
        host: String,
        task_id: String,
    },
    #[serde(alias = "tuki_thread_send_attachments")]
    TukiThreadSend {
        thread_id: String,
        message: String,
        #[serde(default)]
        attachment_ids: Vec<String>,
        output_schema: Option<Contract>,
        target_provider: Option<String>,
        target_handoff_position: Option<i64>,
    },
    TukiThreadUpdate {
        thread_id: String,
        title: String,
    },
    TukiThreadConfigure {
        thread_id: String,
        provider: Option<String>,
        config_id: Option<String>,
        value: Option<String>,
    },
    TukiThreadInterrupt {
        thread_id: String,
        task_id: String,
    },
    TaskStatus {
        task_id: String,
    },
    TaskWait {
        task_id: String,
        timeout_ms: Option<u64>,
    },
    TaskCancel {
        task_id: String,
    },
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Organization {
    Pin,
    Unpin,
    Archive,
    Restore,
    MarkUnread,
    MarkRead,
}

fn target<'a>(d: &'a mut Data, root: &str, id: &str) -> Result<&'a mut Thread> {
    d.threads
        .get_mut(id)
        .filter(|t| t.searchable_in(root))
        .ok_or_else(|| "Unknown thread in this project.".into())
}

fn nonblank(value: &str) -> Result<()> {
    if value.trim().is_empty() {
        return Err("Supply nonempty text.".into());
    }
    Ok(())
}

async fn launch(hub: &Arc<Hub>, caller: &Caller, items: Vec<Launch>, batch: bool) -> Result<Value> {
    if batch && items.iter().any(|item| item.model.is_some()) {
        return Err("Choose a model only for a single immediate task.".into());
    }
    // Git registration or rollback must finish even if the MCP request disconnects.
    let hub = Arc::clone(hub);
    let caller = caller.clone();
    tokio::spawn(async move {
        let mut group = hub
            .launch_group(&caller.id, items, |d| caller.check_write(d))
            .await?;
        let ids: Vec<String> = group
            .tasks
            .iter()
            .filter_map(|r| r["taskId"].as_str().map(str::to_owned))
            .collect();
        let watch = hub
            .data
            .lock()
            .await
            .thread(&caller.id)?
            .track_results(ids.iter().cloned());
        hub.watch_tasks(caller, ids, watch, batch.then(|| group.group_id.clone()));
        if batch {
            return Ok(json!(group));
        }
        let receipt = group.tasks.pop().ok_or("Missing task receipt.")?;
        if receipt["status"] == "notStarted" {
            return Err(string(&receipt["error"])?.into());
        }
        Ok(receipt)
    })
    .await?
}

fn capabilities(hub: &Hub, d: &Data, source: &Thread) -> Value {
    let mut providers = Vec::new();
    for provider in d.provider_ids() {
        if !hub.available_provider(d, provider) {
            continue;
        }
        let mut item = json!({"provider":provider,"name":d.provider_name(provider)});
        let observed = d
            .threads
            .values()
            .filter(|t| {
                t.searchable_in(&source.meta.workspace)
                    && t.meta.provider == provider
                    && t.live.as_ref().is_some_and(|s| !s.is_closed())
                    && matches!(t.chat.status, ThreadStatus::Working | ThreadStatus::Ready)
            })
            .max_by_key(|t| {
                (
                    t.meta.id == source.meta.id,
                    t.meta.fields["updated"].as_u64(),
                )
            });
        if let Some(t) = observed {
            item["models"] = json!(options(t).find(|o| o.id == "model").map(|o| &o.choices));
            item["capabilities"] = json!({"workspaceTools":t.chat.workspace_tools.is_some(),
                "fork":t.meta.fields["canFork"],"list":t.meta.fields["canList"],"title":t.meta.fields["canTitle"]});
        }
        providers.push(item);
    }
    let isolation: &[&str] = if d.worktree_project(&source.meta.workspace).is_ok() {
        &["shared", "worktree"]
    } else {
        &["shared"]
    };
    json!({"providers":providers,"maxConcurrent":8,"isolation":isolation,"maxResultBytes":32000})
}

fn options(t: &Thread) -> impl Iterator<Item = &ConfigOption> {
    t.chat.options.iter().filter(|o| {
        matches!(
            o.id.as_str(),
            "model" | "reasoning" | "reasoning_effort" | "thought_level"
        )
    })
}

pub(super) async fn call(
    hub: &Arc<Hub>,
    caller: &Caller,
    name: &str,
    args: Value,
) -> Result<Value> {
    use Action::*;
    let action: Action = serde_json::from_value(json!({"name":name,"args":args}))?;
    let action = match action {
        TukiRemoteHosts {} => {
            caller.check_write(&*hub.data.lock().await)?;
            return hub.remote_hosts();
        }
        TukiRunRemote(run) => {
            let receipt = hub.run_remote(&caller.id, *run, Some(caller)).await?;
            caller.check_write(&*hub.data.lock().await)?;
            return Ok(receipt);
        }
        TukiRemoteResult { host, task_id } => {
            caller.check_write(&*hub.data.lock().await)?;
            let result = hub.remote_result(&caller.id, &host, &task_id).await?;
            let mut data = hub.data.lock().await;
            caller.check_write(&data)?;
            if finished(&result) {
                data.thread(&caller.id)?
                    .received_result(&format!("{host}:{task_id}"));
            }
            return Ok(result);
        }
        TukiThreadLaunch(item) => return launch(hub, caller, vec![item], false).await,
        DelegateTasks { tasks } => return launch(hub, caller, tasks, true).await,
        TaskGroupWait {
            group_id,
            agent_ids,
            mode,
            timeout_ms,
        } => {
            return hub
                .wait_tasks(
                    &caller.id,
                    Selection::Group {
                        id: group_id,
                        agents: agent_ids,
                        mode,
                    },
                    timeout_ms.unwrap_or(15_000),
                    |d| caller.check(d),
                )
                .await;
        }
        TaskWait {
            task_id,
            timeout_ms,
        } => {
            return hub
                .wait_tasks(
                    &caller.id,
                    Selection::Task(task_id),
                    timeout_ms.unwrap_or(15_000),
                    |d| caller.check(d),
                )
                .await;
        }
        TukiThreadInterrupt { thread_id, task_id } => {
            if thread_id != task_thread(&task_id)? {
                return Err("Task belongs to a different thread.".into());
            }
            TaskCancel { task_id }
        }
        other => other,
    };
    let mut d = hub.data.lock().await;
    caller.check(&d)?;
    let owner = &caller.id;
    let source = &d.threads[owner];
    let root = source.meta.workspace.clone();
    if matches!(action, TukiThreadSend { .. }) {
        caller.check_launch(&d)?;
    }
    match action {
        TukiThreadList { limit } => Ok(history::list(&d, &root, None, limit)),
        TukiThreadSearch { query, limit } => {
            nonblank(&query)?;
            Ok(history::list(&d, &root, Some(&query), limit))
        }
        TukiThreadRead {
            thread_id,
            limit,
            before,
        } => {
            let (page, results) =
                history::read(target(&mut d, &root, &thread_id)?, owner, limit, before);
            let parent = d.thread(owner)?;
            for id in results {
                parent.received_result(&id);
            }
            Ok(page)
        }
        OrchestratorCapabilities {} => Ok(capabilities(hub, &d, source)),
        TaskAnswer {
            task_id,
            request_id,
            content,
        } => {
            caller.check_write(&d)?;
            if source.has_active_task() || source.meta.fields["sideChat"] == true {
                return Err("Only the initiating parent can answer.".into());
            }
            let id = task_thread(&task_id)?;
            let child = d.task_target(owner, id)?;
            child
                .delegated_question(&task_id)
                .filter(|q| q.request_id == request_id && child.running_for(owner))
                .ok_or("Unknown or expired task question.")?;
            let answer = content.to_string();
            if answer.len() > 32000 {
                return Err("The answer exceeds 32000 bytes.".into());
            }
            d.thread(id)?
                .answer_question(request_id.clone(), "accept".into(), Some(answer))?;
            hub.notify();
            Ok(json!({"answered":request_id}))
        }
        TukiThreadSend {
            output_schema,
            thread_id,
            message,
            attachment_ids,
            target_provider,
            target_handoff_position,
        } => {
            nonblank(&message)?;
            let images = attachment_ids
                .iter()
                .map(|id| {
                    source
                        .uploads
                        .iter()
                        .find(|file| file.id == *id)
                        .map(|file| file.image.clone())
                        .ok_or("Unknown or expired upload.")
                })
                .collect::<std::result::Result<Vec<_>, _>>()?;
            let t = d.task_target(owner, &thread_id)?;
            if !hub.available_provider(&d, &t.meta.provider) {
                return Err("Choose an enabled agent.".into());
            }
            if !attachment_ids.is_empty() {
                t.check_attachment_target(
                    target_provider
                        .as_deref()
                        .ok_or("Choose the destination agent.")?,
                    target_handoff_position,
                )?;
            }
            check_target(t, owner)?;
            let id = d
                .thread(&thread_id)?
                .stage_task(
                    &hub.store,
                    owner,
                    Task {
                        message,
                        model: None,
                        contract: output_schema,
                        group_id: None,
                    },
                    images,
                    None,
                )
                .await?;
            // The durable receipt now owns the prompt. Refusal before this point preserves uploads.
            d.thread(owner)?
                .uploads
                .retain(|file| !attachment_ids.contains(&file.id));
            let receipt = start(hub, d.thread(&thread_id)?, owner, &id).await;
            let watch = d.thread(owner)?.track_results([id.clone()]);
            hub.watch_tasks(caller.clone(), vec![id], watch, None);
            Ok(receipt)
        }
        TukiThreadOrganize {
            thread_id,
            revision,
            action,
        } => {
            caller.check_write(&d)?;
            if thread_id == *owner || source.meta.fields["sideChat"] == true {
                return Err("Choose another thread in this project.".into());
            }
            let t = d.thread(&thread_id)?;
            if t.composer.is_some()
                || t.meta.workspace != root
                || t.meta.fields["sideChat"] == true
                || (t.meta.fields["archived"] == true) != (action == Organization::Restore)
            {
                return Err("Unknown thread in this project.".into());
            }
            if t.organization_revision != revision {
                return Err("Thread changed. Read it again.".into());
            }
            match action {
                Organization::Archive | Organization::Restore => {
                    d.change_history(
                        &hub.store,
                        None,
                        &thread_id,
                        crate::runtime::history::Change::Archive(action == Organization::Archive),
                        None,
                    )
                    .await?;
                }
                Organization::Pin | Organization::Unpin => {
                    t.set_flag(&hub.store, "pinned", action == Organization::Pin)
                        .await?
                }
                Organization::MarkUnread | Organization::MarkRead => {
                    t.set_flag(&hub.store, "unread", action == Organization::MarkUnread)
                        .await?
                }
            }
            hub.notify();
            Ok(history::summary(d.thread(&thread_id)?))
        }
        TukiThreadUpdate { thread_id, title } => {
            nonblank(&title)?;
            let t = target(&mut d, &root, &thread_id)?;
            t.rename(title)?;
            t.save(&hub.store).await?;
            hub.notify();
            Ok(history::summary(t))
        }
        TukiThreadConfigure {
            thread_id,
            provider,
            config_id,
            value,
        } => {
            if let Some(p) = &provider {
                validate_provider(&d, p)?;
            }
            let t = target(&mut d, &root, &thread_id)?;
            match (provider, config_id, value) {
                (None, None, None) => {}
                (Some(provider), None, None) => {
                    check_target(t, owner)?;
                    if !t.entries.is_empty()
                        || !t.meta.draft.is_empty()
                        || !t.outbox.images.is_empty()
                        || !t.outbox.queue.is_empty()
                    {
                        return Err("Only empty threads can switch provider.".into());
                    }
                    d.check_provider_change(&thread_id)?;
                    d.thread(&thread_id)?.change_provider(hub, provider).await?;
                    hub.notify();
                }
                (None, Some(config_id), Some(value)) => {
                    check_target(t, owner)?;
                    if t.chat.status != ThreadStatus::Ready
                        || !options(t).any(|o| {
                            o.id == config_id && o.choices.iter().any(|choice| choice.id == value)
                        })
                    {
                        return Err("Choose an advertised model or reasoning option on an idle, connected thread.".into());
                    }
                    t.set_option(config_id, value)?;
                    return Ok(json!({"threadId":thread_id,"requested":true}));
                }
                _ => return Err("Supply a provider or a configId and value together.".into()),
            }
            let t = d.thread(&thread_id)?;
            Ok(
                json!({"threadId":thread_id,"provider":t.meta.provider,"options":options(t).collect::<Vec<_>>()}),
            )
        }
        TaskStatus { task_id } => {
            let result = d.task_status(owner, &task_id)?;
            if finished(&result) {
                d.thread(owner)?.received_result(&task_id);
            }
            Ok(result)
        }
        TaskCancel { task_id } => {
            let id = task_thread(&task_id)?;
            d.task_status(owner, &task_id)?;
            let t = d.thread(id)?;
            t.cancel_task(owner, &task_id)?;
            t.save(&hub.store).await?;
            hub.notify();
            t.task_status(owner, &task_id)
        }
        TukiRemoteHosts {}
        | TukiRunRemote(_)
        | TukiRemoteResult { .. }
        | TukiThreadLaunch(_)
        | DelegateTasks { .. }
        | TaskGroupWait { .. }
        | TaskWait { .. }
        | TukiThreadInterrupt { .. } => unreachable!("handled before locking"),
    }
}
