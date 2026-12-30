import Foundation

@main
struct CompanionTests {
    static let permission = """
    {"id":"p1","type":"permission","title":"Run a command","detail":"make map","canAllow":true,"fields":[]}
    """
    static let question = """
    {"id":"q1","type":"question","title":"Pick a map","detail":"","canAllow":true,"fields":[
      {"name":"kind","title":"Kind","optional":false,"options":[{"value":"a","title":"Trail"}]},
      {"name":"note","title":"Note","optional":true}]}
    """

    static func update(at: Int64 = 9000, reply: String? = nil, result: String = "ok", status: String = "finished",
                       ask: String = "null", id: String = "trail", answer: String = "The southern path",
                       destination: String = "first") -> WatchUpdate {
        WatchUpdate.decode(Data("""
        {"state":"ready","updatedAt":\(at),"running":1,"waiting":0,"completed":1,
         "threads":[{"id":"trail","title":"Trail map","project":"Maps","status":"\(status)"},
                    {"id":"lake","title":"Lake map","status":"waiting"}],
         "projects":[{"root":"/maps","title":"Maps"}],
         "detail":{"id":"\(id)","destination":"\(destination)","title":"Trail map","status":"\(status)","ask":\(ask),"held":0,
           "canSend":true,"canStop":false,"messages":[{"role":"user","text":"Where?"},{"role":"agent","text":"\(answer)"}]}
         \(reply.map { ",\"reply\":\"\($0)\",\"result\":\"\(result)\"" } ?? "")}
        """.utf8))!
    }

    static func plain(_ state: String) -> WatchUpdate {
        WatchUpdate.decode(Data("{\"state\":\"\(state)\",\"updatedAt\":9001}".utf8))!
    }

    static func main() throws {
        delayedRevocation()
        counts()
        try conversations()
        delivery()
        try changedAgent()
        trouble()
        questions()
        speech()
        print("Apple companion checks passed")
    }

    static func delayedRevocation() {
        let relay = RelaySlot<NSObject>()
        let first = NSObject()
        let next = NSObject()
        var stops = 0
        let stop = {
            stops += 1
            relay.current = nil
        }
        relay.current = first
        let late = relay.callback(for: first, stop)
        relay.current = nil
        relay.current = next
        withExtendedLifetime(first) { late() }
        precondition(relay.current === next && stops == 0)
        let current = relay.callback(for: next, stop)
        current()
        current()
        precondition(relay.current == nil && stops == 1)
    }

    static func counts() {
        let now = Date()
        let at = Int64(now.timeIntervalSince1970 * 1000)
        let counts = update(at: at).counts!
        precondition(counts == StatusCounts(updatedAt: at, running: 1, waiting: 0, completed: 1))
        precondition(counts.isCurrent(now) && !counts.isCurrent(now.addingTimeInterval(61)))
        precondition(plain("offline").counts == nil)
        precondition(!StatusCounts(updatedAt: at + 29_999, running: 1, waiting: 0, completed: 1).needsUpdate(since: counts))
        precondition(StatusCounts(updatedAt: at + 30_000, running: 1, waiting: 0, completed: 1).needsUpdate(since: counts))
        precondition(StatusCounts(updatedAt: at, running: 0, waiting: 0, completed: 1).needsUpdate(since: counts))
    }

    static func conversations() throws {
        precondition(WatchUpdate.decode(Data()) == nil && WatchUpdate.decode(Data("{\"state\":\"ready\"}".utf8)) == nil)
        precondition(WatchUpdate.decode(Data("{\"state\":\"ready\",\"updatedAt\":1}".utf8)) == nil)
        var state = WatchState()
        state.show("trail")
        state.receive(update())
        precondition(state.detail?.answer == "The southern path" && state.threads[1].label == "Needs you")
        state.receive(update(at: 8999, answer: "The northern path"))
        precondition(state.detail?.answer == "The southern path", "An older view cannot replace a newer one")
        state.receive(update(at: 9001, answer: "The northern path"))
        precondition(state.detail?.answer == "The northern path")
        state.show("lake")
        precondition(state.detail == nil && state.title == "Lake map", "Never show one conversation under another title")

        state = WatchState()
        state.create()
        state.write("  Plan a hike ", to: WatchDraft(root: "/maps"))
        precondition(state.pending == nil, "Dictation never sends by itself")
        state.confirm()
        let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(state.pending!)) as! [String: String]
        precondition(sent == ["id": state.pending!.id, "action": "create", "text": "Plan a hike", "root": "/maps"])
        var uncertain = state
        state.receive(update(reply: state.pending!.id, id: "hike"))
        precondition(state.open == "hike" && state.detail?.id == "hike" && !state.creating)
        uncertain.lost(uncertain.pending!)
        precondition(uncertain.open == nil && !uncertain.creating && uncertain.notice == WatchState.uncertain)
    }

    static func delivery() {
        var state = WatchState()
        state.show("trail")
        state.receive(update())
        let input = state.detail!.reply
        state.write("   ", to: input)
        precondition(state.draft == nil)
        state.write("Try the lake", to: input)
        state.confirm()
        let request = state.pending!
        precondition(request.action == .send && request.open == "trail" && request.text == "Try the lake")
        precondition(request.destination == "first")
        state.confirm()
        precondition(!state.begin(WatchRequest(action: .stop, open: "trail")) && state.pending == request)
        state.receive(update(at: 9001, reply: "other"))
        precondition(state.pending == request, "Only the reply to this message settles it")
        var done = state
        let before = done
        done.receive(update(at: 9002, reply: request.id, status: "running"))
        precondition(done.pending == nil && done.notice == nil && done.working && !done.alerts(after: before))
        var finished = done
        finished.receive(update(at: 9003))
        precondition(finished.alerts(after: done))

        var refused = state
        refused.receive(update(at: 9002, reply: request.id, result: "failed"))
        var unsent = state
        unsent.unsent(request)
        for kept in [refused, unsent] {
            precondition(kept.draft == WatchDraft(text: "Try the lake", open: "trail", destination: "first"))
            precondition(kept.pending == nil && kept.notice != nil)
        }
        // The note stays beside the unsent words, so it must read true after reconnecting.
        unsent.receive(update(at: 9002))
        precondition(unsent.trouble == nil)
        precondition(unsent.notice == "Couldn’t reach your iPhone. Nothing was sent.")
        var uncertain = state
        uncertain.receive(update(at: 9002, reply: request.id, result: "uncertain"))
        var lost = state
        lost.lost(request)
        for doubtful in [uncertain, lost] {
            precondition(doubtful.draft == nil && doubtful.pending == nil && doubtful.notice == WatchState.uncertain)
        }
    }

    static func changedAgent() throws {
        var state = WatchState()
        state.show("trail")
        state.receive(update())
        let input = state.detail!.reply
        state.receive(update(at: 9001, destination: "second"))
        state.write("Try the lake", to: input)
        state.confirm()
        let request = state.pending!
        let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as! [String: String]
        precondition(sent["destination"] == "first")
        state.receive(update(at: 9002, reply: request.id, result: "failed", destination: "second"))
        let kept = state.draft!
        state.write("Try the summit", to: kept)
        state.confirm()
        precondition(state.pending?.destination == "first" && state.pending?.text == "Try the summit")
        state.show("lake")
        state.write("Wrong conversation", to: input)
        precondition(state.draft == nil)
    }

    static func trouble() {
        var state = WatchState()
        state.show("trail")
        state.receive(update())
        var offline = state
        offline.receive(plain("offline"))
        precondition(offline.trouble == "offline" && offline.detail != nil)
        offline.receive(update(at: 9002))
        precondition(offline.trouble == nil)
        for ended in ["disabled", "revoked"] {
            var closed = state
            let input = state.detail!.reply
            closed.write("Try the lake", to: input)
            var sent = closed
            sent.confirm()
            let request = sent.pending!
            closed.receive(plain(ended))
            closed.receive(update())
            closed.receive(update(at: 9001))
            precondition(closed.view == nil && closed.trouble == ended && closed.draft == nil)
            closed.receive(update(at: 9002))
            precondition(closed.view != nil)
            sent.receive(plain(ended))
            sent.receive(update(at: 9002, reply: request.id, result: "failed"))
            precondition(sent.pending == nil && sent.draft == nil)
            var half = state
            half.receive(update(ask: question))
            let prompt = half.detail!.prompt!
            half.answer("a", to: prompt, field: "kind")
            half.receive(plain(ended))
            half.show("trail")
            half.receive(update(at: 9002, ask: question))
            precondition(half.field?.name == "kind")
        }
        // Revoking deletes the shared pairing, so the phone soon reports the switch as off.
        precondition(WatchState.explain("disabled").contains("paired"))
        state.lost(WatchRequest(action: .sync))
        precondition(state.detail != nil && state.notice == nil && state.trouble == "unreachable")
    }

    static func questions() {
        var state = WatchState()
        state.show("trail")
        state.receive(update(status: "running"))
        let running = state
        state.receive(update(at: 9001, status: "waiting", ask: permission))
        precondition(state.alerts(after: running) && state.field == nil)
        let approval = state.detail!.prompt!
        for allow in [true, false] {
            var replaced = state
            replaced.receive(update(at: 9002, ask: permission.replacingOccurrences(of: "p1", with: "p2")))
            replaced.respond(to: approval, allow: allow)
            precondition(replaced.pending == nil)
            var accepted = state
            accepted.respond(to: approval, allow: allow)
            precondition(accepted.pending?.ask == "p1" && accepted.pending?.allow == allow)
            precondition(accepted.pending?.destination == "first")
        }
        state.receive(update(at: 9002, status: "waiting", ask: question))
        precondition(state.field?.name == "kind")
        let prompt = state.detail!.prompt!
        state.answer("a", to: prompt, field: "kind")
        state.answer("a", to: prompt, field: "kind")
        precondition(state.pending == nil && state.field?.name == "note")
        var replaced = state
        replaced.receive(update(at: 9003, status: "waiting", ask: question.replacingOccurrences(of: "q1", with: "q2")))
        precondition(replaced.field?.name == "kind", "A new question starts over")
        state.answer(nil, to: prompt, field: "note")
        precondition(state.pending?.action == .answer && state.pending?.ask == "q1" && state.pending?.values == ["kind": "a"])

        let form = """
        {"id":"q1","type":"question","title":"Plan","detail":"","canAllow":true,
         "fields":[{"name":"question_0","title":"Route","optional":true,
           "options":[{"value":" a ","title":"Trail"}],"custom":{"name":"question_0_custom","title":"Other"}},
           {"name":"note","title":"Note","optional":true}]}
        """
        var asked = running
        asked.receive(update(at: 9001, ask: form, answer: "npm run deploy"))
        precondition(asked.detail?.answer == "npm run deploy")
        let other = asked.field!.custom!
        precondition(other.title == "Other")
        asked.answer("  ", to: prompt, field: other.name)
        precondition(asked.field?.name == "question_0")
        var otherAnswer = asked
        otherAnswer.answer("Lake", to: prompt, field: other.name)
        precondition(otherAnswer.field?.name == "note")
        otherAnswer.answer("Late", to: prompt, field: other.name)
        otherAnswer.answer(nil, to: prompt, field: "note")
        precondition(otherAnswer.pending?.values == ["question_0_custom": "Lake"])
        var selected = asked
        selected.answer(" a ", to: prompt, field: "question_0")
        selected.answer(nil, to: prompt, field: "note")
        precondition(selected.pending?.values == ["question_0": " a "])
        var skipped = asked
        skipped.answer(nil, to: prompt, field: "question_0")
        skipped.answer(nil, to: prompt, field: "note")
        precondition(skipped.pending?.values == [:])
        asked.receive(update(at: 9002, ask: form.replacingOccurrences(of: "q1", with: "q2")))
        asked.answer("Late", to: prompt, field: other.name)
        precondition(asked.field?.name == "question_0")

        let single = """
        {"id":"q1","type":"question","title":"Which trail?","detail":"","canAllow":true,
         "fields":[{"name":"note","title":"Note","optional":false}]}
        """
        var displayed = running
        displayed.receive(update(at: 9001, ask: single))
        let captured = displayed.detail!.prompt!
        for replacement in [
            update(at: 9002, ask: single.replacingOccurrences(of: "q1", with: "q2")),
            update(at: 9002, ask: single, id: "lake"),
            update(at: 9002, ask: single, destination: "second")
        ] {
            var changed = displayed
            changed.show(replacement.detail!.id)
            changed.receive(replacement)
            changed.answer("The lake", to: captured, field: "note")
            changed.respond(to: captured, allow: nil)
            precondition(changed.pending == nil)
        }
        displayed.answer("The lake", to: captured, field: "note")
        precondition(displayed.pending?.ask == "q1" && displayed.pending?.destination == "first")
    }

    static func speech() {
        let limit = String(repeating: "a", count: 2000)
        precondition(Array(SpeechChunks(" \n ")).isEmpty)
        precondition(Array(SpeechChunks(limit + " 🌿")) == [limit, "🌿"])
        let longWord = String(repeating: "e\u{301}", count: 5000)
        let chunks = Array(SpeechChunks(longWord))
        precondition(chunks.map(\.count) == [2000, 2000, 1000] && chunks.joined() == longWord)
    }
}
