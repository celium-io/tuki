use super::{Arc, Caller, Data, Hub, LabFeature, Result, Value, json, schedules, tool};
use schedules::Change;
use serde::Deserialize;
use tuki_protocol::{ScheduleSpec, Timing};

#[derive(Deserialize)]
#[serde(tag = "name", content = "arguments", deny_unknown_fields)]
enum Tool {
    #[serde(rename = "list_scheduled_tasks")]
    List {},
    #[serde(rename = "schedule_task")]
    Schedule {
        id: Option<String>,
        revision: Option<String>,
        name: String,
        prompt: String,
        timing: Timing,
    },
    #[serde(rename = "set_scheduled_task_enabled")]
    Enable {
        id: String,
        revision: String,
        enabled: bool,
    },
    #[serde(rename = "run_scheduled_task_now")]
    Run { id: String, revision: String },
    #[serde(rename = "delete_scheduled_task")]
    Delete { id: String, revision: String },
}

pub(super) fn definitions() -> Vec<Value> {
    let string = json!({"type":"string"});
    let key = json!({"id":string,"revision":string});
    let mut enabled = key.clone();
    enabled["enabled"] = json!({"type":"boolean"});
    vec![
        tool(
            "list_scheduled_tasks",
            "List this project's schedules and revisions. Requires workspace tools.",
            json!({}),
            &[],
        ),
        tool(
            "schedule_task",
            "Create a task in this project with the current agent. Pass both id and revision to edit. Use Unix milliseconds for once, or local HH:MM, days 0 (Sunday) to 6 and an IANA time zone for weekly. Requires workspace tools.",
            json!({"id":string,"revision":string,"name":string,"prompt":string,"timing":{
                "type":"object","oneOf":[
                    {"properties":{"type":{"const":"once"},"at":{"type":"integer"}},"required":["type","at"],"additionalProperties":false},
                    {"properties":{"type":{"const":"interval"},"minutes":{"type":"integer","minimum":1,"maximum":525600}},"required":["type","minutes"],"additionalProperties":false},
                    {"properties":{"type":{"const":"weekly"},"days":{"type":"array","items":{"type":"integer","minimum":0,"maximum":6}},"time":string,"zone":string},"required":["type","days","time","zone"],"additionalProperties":false}
                ]
            }}),
            &["name", "prompt", "timing"],
        ),
        tool(
            "set_scheduled_task_enabled",
            "Pause or resume a current project task.",
            enabled,
            &["id", "revision", "enabled"],
        ),
        tool(
            "run_scheduled_task_now",
            "Start an extra run in a fresh thread. Future occurrences stay scheduled.",
            key.clone(),
            &["id", "revision"],
        ),
        tool(
            "delete_scheduled_task",
            "Delete a current project task while keeping run history.",
            key,
            &["id", "revision"],
        ),
    ]
}

// Creator and review state are for people managing the workspace.
fn agent_task(mut task: Value) -> Value {
    if let Some(row) = task.as_object_mut() {
        row.remove("createdBy");
    }
    task
}

impl Caller {
    pub(in crate::runtime) fn schedule_root(&self, data: &Data) -> Result<String> {
        Ok(self.live_thread(data)?.meta.workspace.clone())
    }
    pub(super) async fn schedule_tool(
        &self,
        hub: &Arc<Hub>,
        name: &str,
        arguments: &Value,
    ) -> Result<Value> {
        let tool = serde_json::from_value(json!({"name":name,"arguments":arguments}))?;
        let change = match tool {
            Tool::List {} => {
                let data = hub.data.lock().await;
                let root = self.schedule_root(&data)?;
                data.require_lab(LabFeature::ScheduledTasks)?;
                return Ok(json!(
                    data.schedules
                        .values()
                        .filter(|s| s.spec.root == root && s.spec.thread_id.is_none())
                        .map(|s| agent_task(json!(s)))
                        .collect::<Vec<_>>()
                ));
            }
            Tool::Schedule {
                id,
                revision,
                name,
                prompt,
                timing,
            } => {
                let data = hub.data.lock().await;
                let root = self.schedule_root(&data)?;
                let provider = data.threads[&self.id].meta.provider.clone();
                let spec = ScheduleSpec {
                    thread_id: None,
                    max_runs: None,
                    end_at: None,
                    stop_when_done: None,
                    model: None,
                    root,
                    provider,
                    name,
                    prompt,
                    timing,
                };
                match (id, revision) {
                    (None, None) => Change::Create(spec),
                    (Some(id), Some(revision)) => Change::Update(id, revision, spec),
                    _ => return Err("An update requires both the task ID and revision.".into()),
                }
            }
            Tool::Enable {
                id,
                revision,
                enabled,
            } => Change::Enable(id, revision, enabled),
            Tool::Run { id, revision } => Change::Run(id, revision),
            Tool::Delete { id, revision } => Change::Delete(id, revision),
        };
        Ok(agent_task(json!(hub.schedule(Some(self), change).await?)))
    }
}
