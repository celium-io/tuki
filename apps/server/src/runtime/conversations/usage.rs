//! Separate provider snapshots and clears from billable turn deltas.
use super::{
    Result, SaveUsage, Store, Thread, ThreadStatus, Value, json, merge, metadata, now, uuid,
};

fn clear_totals(usage: &mut Value) {
    if let Some(map) = usage.as_object_mut() {
        map.retain(|key, _| matches!(key.as_str(), "size" | "used" | "cost" | "metadata"));
    }
}
impl Thread {
    pub(super) fn update_usage(&mut self, mut event: Value, importing: bool) {
        let current = &mut self.meta.fields["usage"];
        let turn = &mut self.chat.fields["turnUsage"];
        metadata::merge_patch(current, &mut event);
        let fields = event.as_object_mut().expect("usage message");
        fields.remove("type");
        if fields.remove("clearCumulative") == Some(Value::Bool(true)) {
            clear_totals(current);
            if let Some(turn) = turn.as_object_mut() {
                turn.remove("cumulative");
            }
        }
        if let Some(Value::Array(cleared)) = fields.remove("cleared") {
            for key in cleared.iter().filter_map(Value::as_str) {
                for usage in [&mut *current, &mut *turn] {
                    if let Some(object) = usage.as_object_mut() {
                        object.remove(key);
                    }
                }
            }
        }
        if fields.is_empty() {
            return;
        }
        if importing
            || !matches!(
                self.chat.status,
                ThreadStatus::Working | ThreadStatus::Stopping
            )
        {
            // Replay and out-of-turn snapshots establish a baseline, never a new bill.
            if event["cumulative"].is_object() {
                clear_totals(current);
                merge(current, &event["cumulative"]);
            }
            for key in ["cost", "used", "size"] {
                if let Some(value) = event.get(key) {
                    current[key] = value.clone();
                }
            }
        } else {
            merge(&mut self.chat.fields["turnUsage"], &event);
        }
    }
    pub(super) async fn record_usage(&mut self, store: &Store, mut usage: Value) -> Result<()> {
        let cumulative = usage
            .as_object_mut()
            .unwrap()
            .remove("cumulative")
            .unwrap_or_default();
        let mut total = usage.clone();
        let prior = &self.meta.fields["usage"];
        for key in [
            "inputTokens",
            "outputTokens",
            "totalTokens",
            "thoughtTokens",
            "cachedReadTokens",
            "cachedWriteTokens",
        ] {
            let before = prior[key].as_u64().unwrap_or(0);
            if let Some(n) = cumulative[key].as_u64() {
                if usage[key].is_null() {
                    usage[key] = json!(n.saturating_sub(before));
                }
            } else if !cumulative.is_object()
                && let Some(n) = usage[key].as_u64()
            {
                total[key] = json!(before.saturating_add(n));
            }
        }
        if let (Some(n), Some(p)) = (
            usage["cost"]["amount"].as_f64(),
            prior["cost"]["amount"].as_f64(),
        ) && n >= p
            && usage["cost"]["currency"] == prior["cost"]["currency"]
        {
            usage["cost"]["amount"] = json!(n - p);
        }
        if cumulative.is_object() {
            clear_totals(&mut self.meta.fields["usage"]);
            clear_totals(&mut total);
            merge(&mut total, &cumulative);
        }
        merge(&mut self.meta.fields["usage"], &total);
        merge(
            &mut usage,
            &json!({"id":uuid(),"threadId":self.id(),"provider":self.meta.provider,"workspace":self.meta.workspace,"time":now()}),
        );
        store.run(SaveUsage { usage }).await?;
        Ok(())
    }
}
