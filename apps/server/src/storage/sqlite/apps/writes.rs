//! Evaluate an app request under the writer lock, including draft review.
//! For review, run the actual changes and roll back before returning the preview.
use super::*;
use crate::storage::{
    ProjectedRow, RecordChange, RecordOperation,
    app_writes::{
        Applied, Batch, Change, Decision, Plan, Policy, Preview, Proposal, Rule, Settings,
        Submission,
    },
};
use std::collections::HashSet;
use tuki_protocol::{AppReviewChange, AppReviewRow};

pub(in crate::storage::sqlite) fn settings(db: &Connection, app: &str) -> Result<Settings> {
    let (revision,policy):(Option<i64>,Option<String>)=db.query_row(
        "SELECT s.revision,s.policy FROM apps a LEFT JOIN app_write_settings s ON a.id=s.app WHERE a.id=?",
        [app],|r|Ok((r.get(0)?,r.get(1)?)))?;
    Ok(match (revision, policy) {
        (None, None) => Settings {
            revision: 0,
            policy: Policy::ReadOnly {},
        },
        (Some(revision), Some(policy)) if revision > 0 => Settings {
            revision,
            policy: serde_json::from_str(&policy)?,
        },
        _ => return Err("Invalid app settings".into()),
    })
}

pub(in crate::storage::sqlite) fn configure(
    db: &mut Connection,
    app: &str,
    expected: i64,
    policy: Policy,
) -> Result<Settings> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if settings(&tx, app)?.revision != expected {
        return Err("App settings changed".into());
    }
    let revision = expected
        .checked_add(1)
        .ok_or("App settings revision limit reached")?;
    if tx.execute(
        "INSERT INTO app_write_settings(app,revision,policy) VALUES(?,?,?)
        ON CONFLICT(app) DO UPDATE SET revision=excluded.revision,policy=excluded.policy",
        params![app, revision, serde_json::to_string(&policy)?],
    )? != 1
    {
        return Err("App settings not saved".into());
    }
    tx.commit()?;
    Ok(Settings { revision, policy })
}

fn needs_review(rule: Rule, decision: Decision) -> Result<bool> {
    match rule {
        Rule::Deny => Err("App action disabled".into()),
        Rule::Ask => Ok(true),
        Rule::Automatic => Ok(false),
        Rule::AgentDecides => Ok(matches!(decision, Decision::Review)),
    }
}

pub(in crate::storage::sqlite) fn submit(
    db: &mut Connection,
    submission: Submission,
) -> Result<AppResult> {
    let Submission {
        plan,
        reviewed,
        shutdown,
        live,
        deadline,
    } = submission;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (review, preview, applied) = match plan {
        Plan::Records(batch) => records_batch(&tx, batch)?,
        Plan::NewDraft(definition) => {
            let receipt = create(&tx, &definition)?;
            (
                false,
                Preview::Draft(Value::Null),
                Applied::Draft {
                    receipt,
                    sample: definition.sample(),
                },
            )
        }
        Plan::EditDraft {
            app,
            revision,
            definition,
        } => {
            let state = App::load(&tx, &app)?;
            let before = state
                .draft
                .as_ref()
                .or(state.current.as_ref())
                .ok_or("Missing draft")?;
            let review = before.needs_review(&definition);
            let preview = json!({"app":app,"revision":revision,"before":before,"after":definition,"sample":definition.sample()});
            let receipt = apply(&tx, &app, revision, AppChange::SaveDraft(definition), state)?;
            let saved = Applied::Draft {
                receipt,
                sample: preview["sample"].clone(),
            };
            (review, Preview::Draft(preview), saved)
        }
    };
    if reviewed
        .as_ref()
        .is_some_and(|expected| expected != &preview)
    {
        return Err("App review changed".into());
    }
    if live.upgrade().is_none()
        || *shutdown.borrow()
        || shutdown.has_changed().is_err()
        || std::time::Instant::now() >= deadline
    {
        return Err("App request expired".into());
    }
    if review && reviewed.is_none() {
        tx.rollback()?;
        return Ok(AppResult::Review(preview));
    }
    tx.commit()?;
    Ok(AppResult::Applied(applied))
}

fn records_batch(tx: &Connection, batch: Batch) -> Result<(bool, Preview, Applied)> {
    let app = &batch.app;
    let current = settings(tx, app)?;
    if current != batch.settings || !(1..=50).contains(&batch.changes.len()) {
        return Err("App settings or batch changed".into());
    }
    let definition = super::published(tx, app, batch.published)?;
    let mut review = false;
    let mut seen = HashSet::new();
    let mut preview = Vec::new();
    let mut items = Vec::new();
    // The trusted viewer fixes the write boundary before the provider starts.
    // Recheck every selected revision under the same lock as the batch.
    if let Some((view, rows)) = &batch.selection {
        if rows.is_empty() {
            return Err("Invalid selection".into());
        }
        records::check_selection(tx, app, &definition, view, rows)?;
    }
    for Proposal {
        view,
        action,
        decision,
    } in batch.changes
    {
        let collection = &definition.view(&view)?.collection;
        review |= needs_review(
            crate::storage::app_writes::rule(current.policy, &action),
            decision,
        )?;
        if let Policy::Custom { toggle, .. } = current.policy {
            let is_flag = |key: &String| definition.is_toggle(collection, key);
            let changes_flag = match &action {
                Change::Create { fields } => fields.keys().any(is_flag),
                Change::Edit { set, clear, .. } => set.keys().chain(clear).any(is_flag),
                Change::Toggle { .. } | Change::Delete { .. } => false,
            };
            if changes_flag {
                review |= needs_review(toggle, decision)?;
            }
        }
        let run = |operation| -> Result<ProjectedRow> {
            let AppResult::Row(row) = records::run(tx, app, &definition, &view, operation)? else {
                return Err("Expected a record".into());
            };
            Ok(row)
        };
        let (id, operation) = match action {
            Change::Create { fields } => (None, RecordOperation::Create(Value::Object(fields))),
            Change::Edit {
                id,
                revision,
                set,
                clear,
            } => (
                Some(id.clone()),
                RecordOperation::Change {
                    id,
                    expected: revision,
                    change: RecordChange::Edit { set, clear },
                },
            ),
            Change::Toggle {
                id,
                revision,
                field,
                value,
            } => (
                Some(id.clone()),
                RecordOperation::Change {
                    id,
                    expected: revision,
                    change: RecordChange::SetFlag { field, value },
                },
            ),
            Change::Delete { id, revision } => (
                Some(id.clone()),
                RecordOperation::Change {
                    id,
                    expected: revision,
                    change: RecordChange::Delete,
                },
            ),
        };
        if let Some((selected_view, rows)) = &batch.selection
            && (selected_view != &view || !rows.iter().any(|row| Some(&row.id) == id.as_ref()))
        {
            return Err("Change outside the selection".into());
        }
        let before = if let Some(id) = id {
            if !seen.insert((collection, id.clone())) {
                return Err("Duplicate app record".into());
            }
            Some(run(RecordOperation::Read { id })?.row)
        } else {
            None
        };
        let result = run(operation)?;
        // Only existing rows have a stable ID before commit.
        preview.push(AppReviewChange {
            view,
            before,
            after: AppReviewRow {
                fields: result.row.fields.clone(),
                trashed: result.trashed,
            },
        });
        items.push(result);
    }
    if let Some(mut exchange) = batch.exchange {
        exchange.result = tuki_protocol::AppChatResult::Saved {
            count: items.len() as u32,
        };
        super::save_exchange(tx, app, &exchange)?;
    }
    let preview = Preview::Records {
        app: batch.app,
        published: batch.published,
        changes: preview,
    };
    Ok((review, preview, Applied::Records(items)))
}
