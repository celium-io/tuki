import Foundation

// A queued callback belongs to the context that requested it. Check the
// identity when the callback runs, after any intervening pairing change.
final class RelaySlot<Relay: AnyObject> {
    var current: Relay?

    func callback(for owner: Relay, _ action: @escaping () -> Void) -> () -> Void {
        { [weak self, weak owner] in
            guard let owner, self?.current === owner else { return }
            action()
        }
    }
}

// Only this aggregate may cross the app-group boundary.
struct StatusCounts: Codable, Hashable {
    let updatedAt: Int64
    let running: Int
    let waiting: Int
    let completed: Int

    var expires: Date { Date(timeIntervalSince1970: Double(updatedAt) / 1000 + 60) }

    func isCurrent(_ date: Date = Date()) -> Bool {
        let remaining = expires.timeIntervalSince(date)
        return running >= 0 && waiting >= 0 && completed >= 0 && remaining > 0 && remaining <= 60
    }

    func needsUpdate(since old: StatusCounts?) -> Bool {
        guard let old else { return true }
        return old.running != running || old.waiting != waiting || old.completed != completed
            || updatedAt - old.updatedAt >= 30_000
    }
}

// Avoid feeding a multi-page transcript to a speech engine as a single
// utterance. Prefer a pause between words and keep grapheme clusters intact.
struct SpeechChunks: Sequence, IteratorProtocol {
    private var rest: Substring

    init(_ text: String) { rest = text[...] }

    mutating func next() -> String? {
        while !rest.isEmpty {
            let prefix = rest.prefix(2000)
            var cut = prefix.endIndex
            if cut < rest.endIndex, let word = prefix.lastIndex(where: \.isWhitespace) {
                cut = rest.index(after: word)
            }
            let chunk = rest[..<cut].trimmingCharacters(in: .whitespacesAndNewlines)
            rest = rest[cut...]
            if !chunk.isEmpty { return chunk }
        }
        return nil
    }
}

struct WatchRequest: Codable, Equatable, Identifiable {
    enum Action: String, Codable { case sync, send, create, stop, resume, respond, answer, phone }

    var id = UUID().uuidString
    let action: Action
    var open: String?
    var text: String?
    var root: String?
    var ask: String?
    var allow: Bool?
    var values: [String: String]?
    var destination: String?
}

// What the phone sends, either as an answer to a request or when something changed.
struct WatchUpdate: Decodable {
    enum State: String, Decodable { case ready, offline, update, revoked, disabled, handoff }
    enum Result: String, Decodable { case ok, failed, uncertain }

    struct Thread: Decodable, Identifiable {
        let id: String
        let title: String
        let project: String?
        let status: String

        var label: String? {
            switch status {
            case "running": return "Working"
            case "waiting": return "Needs you"
            case "finished": return "Done"
            default: return nil
            }
        }
    }
    struct Project: Decodable {
        let root: String
        let title: String
    }
    struct Message: Decodable, Equatable {
        let role: String
        let text: String
    }
    struct Field: Decodable {
        struct Option: Decodable {
            let value: String
            let title: String
        }
        let name: String
        let title: String
        let optional: Bool
        let options: [Option]?
        struct Custom: Decodable {
            let name: String
            let title: String
        }
        let custom: Custom?
    }
    struct Ask: Decodable {
        let id: String
        let type: String
        let title: String
        let detail: String
        let canAllow: Bool
        let fields: [Field]
    }
    struct Detail: Decodable {
        let id: String
        let destination: String
        let title: String
        let status: String
        let messages: [Message]
        let doing: String?
        let ask: Ask?
        let held: Int
        let canSend: Bool
        let canStop: Bool

        var prompt: WatchPrompt? { ask.map { WatchPrompt(thread: id, destination: destination, ask: $0.id) } }
        var reply: WatchDraft { WatchDraft(open: id, destination: destination) }
        var answer: String? { messages.last { $0.role == "agent" }?.text }
    }

    let state: State
    let updatedAt: Int64
    let running: Int?
    let waiting: Int?
    let completed: Int?
    let threads: [Thread]?
    let projects: [Project]?
    let detail: Detail?
    let reply: String?
    let result: Result?
    let note: String?

    var counts: StatusCounts? {
        guard state == .ready, let running, let waiting, let completed else { return nil }
        return StatusCounts(updatedAt: updatedAt, running: running, waiting: waiting, completed: completed)
    }

    static func decode(_ data: Data) -> WatchUpdate? {
        guard data.count <= 60 * 1024, let update = try? JSONDecoder().decode(Self.self, from: data),
              update.state != .ready || update.threads != nil else { return nil }
        return update
    }
}

struct WatchPrompt: Hashable {
    let thread: String
    let destination: String
    let ask: String
}

// Where a dictated message will go. A nil conversation starts a new one.
struct WatchDraft: Hashable {
    var text = ""
    var open: String?
    var root: String?
    var destination: String?
}

struct WatchState {
    static let uncertain = "No confirmation. Check the conversation before you send it again."

    private(set) var view: WatchUpdate?
    private var endedAt: Int64?
    private(set) var trouble: String?
    private(set) var open: String?
    private(set) var creating = false
    private(set) var draft: WatchDraft?
    private(set) var pending: WatchRequest?
    private(set) var notice: String?
    private var answers: [String: String] = [:]
    private var answering: WatchPrompt?

    var threads: [WatchUpdate.Thread] { view?.threads ?? [] }
    var detail: WatchUpdate.Detail? { view?.detail?.id == open ? view?.detail : nil }
    var busy: Bool { pending != nil }
    var working: Bool { detail?.status == "running" || pending?.action == .send || pending?.action == .create }
    var title: String { detail?.title ?? threads.first { $0.id == open }?.title ?? "Tuki" }

    // A question is answered one field at a time. The next one without an answer is on screen.
    var field: WatchUpdate.Field? {
        guard let ask = detail?.ask, ask.canAllow else { return nil }
        return ask.fields.first { given[$0.name] == nil }
    }
    private var given: [String: String] { answering == detail?.prompt ? answers : [:] }

    mutating func show(_ id: String?) {
        open = id
        creating = false
        draft = nil
        notice = nil
    }

    mutating func create() {
        creating = true
        notice = nil
    }

    mutating func write(_ text: String, to input: WatchDraft) {
        let words = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(2000))
        guard !words.isEmpty, open == input.open, open != nil || creating else { return }
        draft = input
        draft?.text = words
    }

    // Leaves the last screen without touching a request that is already on its way.
    mutating func back() {
        if draft != nil { draft = nil }
        else if creating { creating = false }
        else { show(nil) }
    }

    @discardableResult
    mutating func begin(_ request: WatchRequest) -> Bool {
        guard pending == nil else { return false }
        pending = request
        draft = nil
        notice = nil
        return true
    }

    mutating func confirm() {
        guard let draft else { return }
        begin(draft.open == nil ? WatchRequest(action: .create, text: draft.text, root: draft.root)
              : WatchRequest(action: .send, open: draft.open, text: draft.text, destination: draft.destination))
    }

    mutating func respond(to prompt: WatchPrompt, allow: Bool?) {
        guard prompt == detail?.prompt else { return }
        begin(WatchRequest(action: allow == nil ? .answer : .respond, open: prompt.thread,
                           ask: prompt.ask, allow: allow, destination: prompt.destination))
    }

    // Dictation can finish after another viewer has answered or the watch has moved on.
    mutating func answer(_ value: String?, to prompt: WatchPrompt, field name: String) {
        guard !busy, prompt == detail?.prompt, let field, let ask = detail?.ask,
              name == field.name || name == field.custom?.name else { return }
        if let value {
            guard !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        } else if !field.optional || name != field.name { return }
        var next = given
        // Mark the choice complete even when the answer uses its custom key.
        next[field.name] = ""
        next[name] = value ?? ""
        if ask.fields.allSatisfy({ next[$0.name] != nil }) {
            answers = [:]
            answering = nil
            begin(WatchRequest(action: .answer, open: prompt.thread, ask: prompt.ask,
                               values: next.filter { !$0.value.isEmpty }, destination: prompt.destination))
        } else {
            answers = next
            answering = prompt
        }
    }

    // The phone was out of reach, so the request never left the watch.
    mutating func unsent(_ request: WatchRequest) {
        trouble = "unreachable"
        if pending == request { refuse("Couldn’t reach your iPhone. Nothing was sent.") }
    }

    // The phone may have acted on a request without the watch hearing about it.
    mutating func lost(_ request: WatchRequest) {
        trouble = "unreachable"
        if pending == request { doubt() }
    }

    private mutating func doubt() {
        pending = nil
        creating = false
        notice = Self.uncertain
    }

    // Nothing happened, so keep the words for another try.
    private mutating func refuse(_ reason: String) {
        if let request = pending, let text = request.text {
            draft = WatchDraft(text: text, open: request.open, root: request.root, destination: request.destination)
        }
        pending = nil
        notice = reason
    }

    private mutating func settle(_ update: WatchUpdate) {
        guard let request = pending, request.id == update.reply else { return }
        if update.state == .handoff {
            pending = nil
            notice = "Unlock Tuki on your iPhone to continue there."
        } else if update.result == .failed {
            refuse(update.note ?? "That didn’t work. Try again.")
        } else if update.result != .ok {
            doubt()
        } else {
            pending = nil
            if request.action == .create {
                creating = false
                open = update.detail?.id
            }
        }
    }

    mutating func receive(_ update: WatchUpdate) {
        if let endedAt, update.updatedAt <= endedAt { return }
        if update.state == .disabled || update.state == .revoked {
            guard update.updatedAt >= view?.updatedAt ?? 0 else { return }
            self = WatchState()
            endedAt = update.updatedAt
            trouble = update.state.rawValue
            return
        }
        settle(update)
        if update.state == .handoff { return }
        guard update.state == .ready else {
            // Keep the last conversation on screen while the connection comes back.
            trouble = update.state.rawValue
            return
        }
        guard update.updatedAt >= view?.updatedAt ?? 0 else { return }
        view = update
        trouble = nil
    }

    // Changes that deserve a tap on the wrist.
    func alerts(after previous: WatchState) -> Bool {
        guard let before = previous.detail, let now = detail, before.id == now.id else { return false }
        return (now.ask != nil && now.ask?.id != before.ask?.id)
            || (before.status == "running" && now.status != "running")
    }

    static func explain(_ trouble: String) -> String {
        switch trouble {
        case "disabled": return "Open Tuki on your iPhone. Make sure it’s paired, then turn on Watch and widgets in Thread options."
        case "revoked": return "This iPhone lost access. Pair it again from your computer."
        case "update": return "Update Tuki on your iPhone and computer."
        case "offline": return "Can’t reach your computer. Trying again…"
        default: return "Can’t reach your iPhone. Trying again…"
        }
    }
}
