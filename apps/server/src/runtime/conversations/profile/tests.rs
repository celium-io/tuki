use super::*;
use serde_json::json;

fn row(t: &Turn, kind: Kind) -> &ProfileCategory {
    t.summary
        .categories
        .iter()
        .find(|r| r.category == kind)
        .unwrap()
}

#[test]
fn elapsed_time_has_one_owner_and_linked_tools_pause_independently() {
    let mut t = Turn::new(1, 100, 20);
    t.event(&json!({"type":"thought"}), 2, 10);
    t.event(&json!({"type":"thought"}), 2, 14);
    t.event(&json!({"type":"agent"}), 3, 20);
    t.event(&json!({"type":"tool","id":"a","kind":"execute"}), 4, 30);
    t.event(
        &json!({"type":"work","kind":"tool","toolKind":"read","owner":"child","id":"a"}),
        5,
        40,
    );
    t.event(
        &json!({"type":"permission","toolId":"a","requestId":"grant"}),
        0,
        50,
    );
    t.event(&json!({"type":"question","requestId":"ask"}), 0, 60);
    t.answer("invalid", 61);
    t.answer("grant", 80);
    t.answer("ask", 90);
    t.event(
        &json!({"type":"tool","id":"a","kind":"execute","status":"completed"}),
        4,
        100,
    );
    t.event(
        &json!({"type":"work","kind":"tool","toolKind":"read","owner":"child","id":"a","status":"failed"}),
        5,
        120,
    );
    t.event(
        &json!({"type":"activity","id":"compact:a","compactionStatus":"in_progress"}),
        6,
        130,
    );
    t.event(
        &json!({"type":"activity","id":"compact:a","compactionStatus":"completed"}),
        6,
        160,
    );
    t.event(&json!({"type":"subagent","state":"Running"}), 7, 165);
    t.event(&json!({"type":"subagent","state":"Idle"}), 7, 175);
    t.event(
        &json!({"type":"workState","state":"idle","background":["one"]}),
        0,
        180,
    );
    t.tick(200);
    assert_eq!(row(&t, Thinking).count, 1);
    for (kind, ms) in [
        (WaitingForModel, 30),
        (Thinking, 10),
        (Responding, 10),
        (Execute, 30),
        (Approval, 30),
        (Question, 10),
        (Read, 20),
        (Compacting, 30),
        (ChildAgent, 10),
        (Background, 20),
    ] {
        assert_eq!(row(&t, kind).ms, ms, "{kind:?}");
    }
    assert_eq!(row(&t, Execute).tool_ms, Some(40));
    assert_eq!(row(&t, Read).tool_ms, Some(80));
    let spans = t.snapshot().spans;
    assert!(
        spans
            .iter()
            .any(|s| s.entry == Some(5) && s.status == Some(Status::Failed) && s.ms == 80)
    );
    let mut checkpoint = crate::storage::ProfileCheckpoint::default();
    checkpoint.include(&mut t.summary);
    let result = checkpoint.totals;
    assert_eq!((result.worked_ms, result.waited_ms), (160, 40));
}

#[test]
fn silence_thresholds_exclude_tools_and_user_waits() {
    for ms in [QUIET - 1, QUIET, STALLED - 1, STALLED, STALLED + 1] {
        let mut t = Turn::new(1, 0, 0);
        t.tick(ms);
        assert_eq!(
            t.summary.flags.contains(&ProfileFlag::Stalled),
            ms >= STALLED
        );
        assert_eq!(
            t.primary.as_ref().unwrap().category,
            if ms < QUIET {
                WaitingForModel
            } else {
                NoOutput
            }
        );
    }
    let mut t = Turn::new(1, 0, 0);
    t.event(&json!({"type":"tool","id":"one"}), 2, 0);
    t.event(
        &json!({"type":"permission","toolId":"one","requestId":"p"}),
        0,
        STALLED,
    );
    t.answer("p", 2 * STALLED);
    t.tick(3 * STALLED);
    let write = t.snapshot();
    assert!(write.turn.flags.is_empty());
    assert_eq!(row(&t, Other).tool_ms, Some(2 * STALLED));
    assert!(
        write
            .spans
            .iter()
            .filter(|s| s.category == Other)
            .all(|s| s.status == Some(Status::Unfinished))
    );
}

#[test]
fn queue_and_overnight_gaps_never_inflate_work_or_waits() {
    let mut rows = [
        Turn::new(1, 100, 20),
        Turn::new(2, 130, 30),
        Turn::new(3, 86_400_200, 10),
    ]
    .map(|mut t| {
        t.tick(20);
        t.summary
    });
    let mut checkpoint = crate::storage::ProfileCheckpoint::default();
    for row in &mut rows {
        checkpoint.include(row);
    }
    let result = checkpoint.totals;
    assert_eq!((result.worked_ms, result.waited_ms), (60, 0));
    assert_eq!(result.between_ms, 86_400_040);
    assert_eq!(rows.map(|r| r.between_ms), [0, 0, 86_400_040]);
}

#[test]
fn an_open_view_cannot_split_streaming_text_or_end_a_turn() {
    let mut recorder = Recorder::default();
    recorder.start(1, None);
    recorder.observe(&json!({"type":"agent"}), 2);
    assert_eq!(recorder.writes()[0].spans.len(), 2);
    recorder.committed(true);
    for _ in 0..10_000 {
        recorder.observe(&json!({"type":"agent"}), 2);
        assert!(recorder.writes().is_empty());
    }
    recorder.stop();
    recorder.observe(&json!({"type":"thought"}), 3);
    recorder.finish(false);
    recorder.start(4, None);
    let pending = recorder.writes();
    assert_eq!(pending.len(), 2);
    assert_eq!(pending[0].from, 1);
    assert_eq!(pending[0].spans.last().unwrap().category, Stopping);
    assert!(!pending[0].turn.active && pending[0].turn.flags.is_empty());
    assert!(pending[1].turn.active);
    assert!(!recorder.committed(false));
    assert!(recorder.committed(false));
    assert!(!recorder.committed(false));
    recorder.detach(&[2]);
    assert!(recorder.writes()[0].turn.rewound);
    recorder.committed(true);
    recorder.reject();
    assert!(recorder.writes()[0].discard);
}

#[test]
fn tool_interleavings_conserve_elapsed_time() {
    for a in 1..10 {
        for b in 1..10 {
            let mut t = Turn::new(0, 0, 0);
            t.event(&json!({"type":"tool","kind":"read","id":"r"}), 1, 0);
            t.event(&json!({"type":"tool","kind":"edit","id":"e"}), 2, 1);
            let mut ends = [(a, 1), (b + 1, 2)];
            ends.sort();
            for (at, entry) in ends {
                t.event(&json!({"type":"tool","kind":if entry==1 {"read"} else {"edit"},"status":"completed"}), entry, at);
            }
            t.tick(15);
            assert_eq!(t.summary.categories.iter().map(|c| c.ms).sum::<u64>(), 15);
            assert_eq!(row(&t, Read).ms + row(&t, Edit).ms, a.max(b + 1));
            assert_eq!(row(&t, Read).tool_ms, Some(a));
            assert_eq!(row(&t, Edit).tool_ms, Some(b));
        }
    }
}

#[test]
fn heartbeats_do_not_hide_a_stall_or_delay_the_explicit_clear() {
    let mut t = Turn::new(0, 0, 0);
    t.event(
        &json!({"type":"activity","id":"compact:x","compactionStatus":"in_progress"}),
        1,
        20,
    );
    t.event(&json!({"type":"activity","id":"compact:x"}), 1, 40);
    for at in (20_000..120_000).step_by(20_000) {
        t.event(
            &json!({"type":"workState","state":"running","background":[]}),
            0,
            at,
        );
    }
    t.tick(40 + STALLED);
    assert_eq!(row(&t, Compacting).ms, 20);
    assert_eq!(row(&t, NoOutput).ms, STALLED);
    assert_eq!(t.summary.flags, [ProfileFlag::Stalled]);
}

#[test]
fn a_failed_batch_can_be_paged_without_counting_provisional_rows_twice() {
    use crate::storage::{ProfileCheckpoint, ProfilePage};

    let make_turn = |entry, active| {
        let mut turn = Turn::new(entry, entry as u64 * 100, 10);
        turn.tick(50);
        turn.summary.active = active;
        turn.snapshot()
    };
    let first = make_turn(1, false);
    let next = make_turn(2, false);
    let live = make_turn(3, true);
    let page = || {
        let mut completed = ProfileCheckpoint::default();
        let mut row = first.turn.clone();
        completed.include(&mut row);
        let mut active = next.turn.clone();
        active.active = true;
        active.spans = Some(first.spans.clone());
        ProfilePage {
            completed,
            rows: vec![row],
            before_found: false,
            active: Some(active),
        }
    };
    let batch = vec![next.clone(), live.clone()];
    let before = page()
        .project("t".into(), batch.clone(), Some(&live.turn.id), None, 1)
        .unwrap();
    assert_eq!(before.revision, 2);
    assert_eq!(before.turns[0].id, next.turn.id);
    assert_eq!(before.turns[0].between_ms, 40);
    assert_eq!(before.totals.worked_ms, 150);
    assert_eq!(before.totals.between_ms, 80);
    assert!(before.more);

    let mut older = page();
    older.before_found = true;
    older.rows.clear();
    let empty = older
        .project("t".into(), batch.clone(), Some(&first.turn.id), None, 50)
        .unwrap();
    assert!(empty.turns.is_empty() && !empty.more);
    assert_eq!(empty.totals, before.totals);

    let mut detail = page();
    detail.rows.clear();
    let result = detail
        .project("t".into(), batch, None, Some(&next.turn.id), 0)
        .unwrap();
    assert_eq!(result.turns[0].spans.as_ref(), Some(&next.spans));
    assert_eq!(result.totals, before.totals);
    let mut discard = next.clone();
    discard.discard = true;
    assert!(
        page()
            .project("t".into(), vec![discard], Some(&next.turn.id), None, 50)
            .is_err()
    );
}

#[test]
fn agent_media_counts_as_output_even_without_a_message_id() {
    let mut t = Turn::new(1, 0, 0);
    for n in 1..=6 {
        t.event(
            &json!({"type":"media","role":"agent"}),
            n,
            n as u64 * 20_000,
        );
    }
    t.event(&json!({"type":"media","role":"thought"}), 7, 140_000);
    t.event(&json!({"type":"media","role":"user"}), 8, 145_000);
    t.tick(150_000);
    assert!(t.summary.flags.is_empty());
    assert_eq!(row(&t, Responding).ms, 120_000);
    assert_eq!(row(&t, Thinking).ms, 10_000);
    assert_eq!(t.primary.unwrap().entry, Some(7));
}
