//! Validate recorded timings independently of provider state or live access.
use super::{HashMap, ProfileTurn, Result, Value, unique};
use crate::runtime::history::MAX_WAKE_TIME;
use tuki_protocol::ProfileFlag;

pub(super) fn validate(turns: &mut [ProfileTurn], entries: &[Value]) -> Result<()> {
    if turns.is_empty() {
        return Ok(());
    }
    unique(turns.iter().map(|t| t.id.as_str()))?;
    let positions: HashMap<_, _> = entries
        .iter()
        .filter_map(|e| Some((e["position"].as_i64()?, e["type"].as_str()?)))
        .collect();
    for turn in turns {
        crate::storage::check_profile_id(&turn.id)?;
        if turn.prompt.is_some()
            || turn.between_ms != 0
            || !(0..9_007_199_254_740_991).contains(&turn.entry)
            || (!turn.rewound && positions.get(&turn.entry) != Some(&"user"))
            || turn.started.saturating_add(turn.duration_ms) > MAX_WAKE_TIME
            || turn.queued_ms > turn.started
            || turn
                .flags
                .iter()
                .enumerate()
                .any(|(i, f)| turn.flags[..i].contains(f))
        {
            return Err("Invalid profile turn".into());
        }
        // The snapshot can be taken during a live turn. Only the portable
        // copy ends here. File validation rejects a non-canonical active turn.
        if turn.active {
            turn.active = false;
            if !turn.flags.contains(&ProfileFlag::Interrupted) {
                turn.flags.push(ProfileFlag::Interrupted);
            }
        }
        let spans = turn.spans.as_ref().ok_or("Missing profile timeline")?;
        let categories = &turn.categories;
        let mut elapsed = 0_u64;
        for (i, c) in categories.iter().enumerate() {
            if categories[..i]
                .iter()
                .any(|prev| prev.category == c.category)
                || c.tool_ms.is_some() != c.category.is_tool()
            {
                return Err("Invalid profile category".into());
            }
            elapsed = elapsed.saturating_add(c.ms);
        }
        if elapsed != turn.duration_ms || (elapsed > 0 && spans.is_empty()) {
            return Err("Invalid profile duration".into());
        }
        // Concurrent tools can overlap. Category time accounts for elapsed
        // time once, while tool time includes every observed interval.
        let mut span_ms = vec![0_u64; categories.len()];
        for span in spans {
            let index = categories
                .iter()
                .position(|c| c.category == span.category)
                .ok_or("Unknown profile category")?;
            if span.offset_ms.saturating_add(span.ms) > elapsed
                || span.entry.is_some_and(|p| !positions.contains_key(&p))
                || span.status.is_some() != span.category.is_tool()
            {
                return Err("Invalid profile span".into());
            }
            span_ms[index] = span_ms[index].saturating_add(span.ms);
        }
        for (c, ms) in categories.iter().zip(span_ms) {
            if ms > MAX_WAKE_TIME || ms < c.ms || c.tool_ms.unwrap_or(c.ms) != ms {
                return Err("Invalid activity duration".into());
            }
        }
    }
    Ok(())
}
