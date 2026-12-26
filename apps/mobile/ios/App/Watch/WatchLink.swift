import Combine
import Foundation
import WatchConnectivity
import WatchKit

final class WatchLink: NSObject, ObservableObject, WCSessionDelegate {
    @Published private(set) var state = WatchState()
    let reading = Reading()
    private var foreground = false
    private var next: Timer?
    private var lastCounts: Int64 = 0

    override init() {
        super.init()
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func setForeground(_ active: Bool) {
        foreground = active
        if !active { reading.stop() }
        follow()
    }

    // The watch owns what is on screen. Ask for it again whenever Tuki is in front.
    private func follow() {
        next?.invalidate()
        // A request that is on its way asks again when it ends.
        if foreground && !state.busy { send(WatchRequest(action: .sync, open: state.open)) }
    }

    private func followLater() {
        next?.invalidate()
        guard foreground else { return }
        let wait: TimeInterval = state.working || state.trouble != nil ? 5 : 20
        next = Timer.scheduledTimer(withTimeInterval: wait, repeats: false) { [weak self] _ in self?.follow() }
    }

    // Changes the screen, then sends the request that the change started.
    func update(_ change: (inout WatchState) -> Void) {
        let open = state.open
        let sent = state.pending
        change(&state)
        if state.open != open || state.draft != nil { reading.stop() }
        if let request = state.pending, request != sent { send(request) }
        else if state.open != open { follow() }
    }

    func act(_ action: WatchRequest.Action, on detail: WatchUpdate.Detail) {
        update { $0.begin(WatchRequest(action: action, open: detail.id, destination: detail.destination)) }
    }

    // Reads repeat on their own. A message or an answer is sent only once.
    private func send(_ request: WatchRequest) {
        let session = WCSession.default
        guard session.activationState == .activated, session.isReachable,
              let data = try? JSONEncoder().encode(request) else {
            state.unsent(request)
            followLater()
            return
        }
        var answered = false
        func finish(_ update: WatchUpdate?) {
            guard !answered else { return }
            answered = true
            if let update { receive(update) } else { state.lost(request) }
            // The iPhone handles one request at a time. Never let refreshes pile up.
            if request.action == .sync { followLater() } else { follow() }
        }
        session.sendMessage(["request": data], replyHandler: { reply in
            let update = (reply["view"] as? Data).flatMap(WatchUpdate.decode)
            DispatchQueue.main.async { finish(update) }
        }, errorHandler: { _ in
            DispatchQueue.main.async { finish(nil) }
        })
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { finish(nil) }
    }

    private func receive(_ update: WatchUpdate) {
        let previous = state
        state.receive(update)
        if state.detail?.answer != previous.detail?.answer { reading.stop() }
        if foreground && state.alerts(after: previous) { WKInterfaceDevice.current().play(.notification) }
    }

    func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        if state == .activated { self.session(session, didReceiveApplicationContext: session.receivedApplicationContext) }
        sessionReachabilityDidChange(session)
    }

    func sessionReachabilityDidChange(_ session: WCSession) {
        DispatchQueue.main.async { if session.isReachable { self.follow() } }
    }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        guard let update = (message["view"] as? Data).flatMap(WatchUpdate.decode) else { return }
        DispatchQueue.main.async { self.receive(update) }
    }

    // Application context can outlive the phone session. It only carries counts.
    func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
        guard let at = context["updatedAt"] as? Int64, let data = context["counts"] as? Data else { return }
        DispatchQueue.main.async {
            guard at >= self.lastCounts else { return }
            self.lastCounts = at
            StatusStore.save(try? JSONDecoder().decode(StatusCounts.self, from: data))
        }
    }
}
