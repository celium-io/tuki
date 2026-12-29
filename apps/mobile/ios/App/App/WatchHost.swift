import JavaScriptCore
import UIKit
import WatchConnectivity

// iOS starts Tuki in the background for a watch message, even while the iPhone is
// locked. This runs watch.js, the shared relay, without a page.
final class WatchHost: NSObject, WCSessionDelegate, URLSessionWebSocketDelegate {
    static let shared = WatchHost()

    var opened: (() -> Void)?
    private let relay = RelaySlot<JSContext>()
    private var replies: [String: ([String: Any]) -> Void] = [:]
    private var sockets: [Int: URLSessionWebSocketTask] = [:]
    private var handlers: [Int: JSValue] = [:]
    private var timers: [Int: Timer] = [:]
    private var serial = 0
    private var background = UIBackgroundTaskIdentifier.invalid
    private lazy var network = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: .main)

    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any],
                 replyHandler: @escaping ([String: Any]) -> Void) {
        let data = message["request"] as? Data
        DispatchQueue.main.async { self.receive(data, replyHandler) }
    }

    private func receive(_ data: Data?, _ reply: @escaping ([String: Any]) -> Void) {
        guard let data, data.count <= 40 * 1024, let json = String(data: data, encoding: .utf8),
              let request = try? JSONDecoder().decode(WatchRequest.self, from: data) else { return reply([:]) }
        guard let pairing = WatchAccess.pairing else { return reply(state("disabled", request.id)) }
        if request.action == .phone {
            WatchAccess.handOff(request.open ?? "")
            opened?()
            return reply(state("handoff", request.id))
        }
        if relay.current == nil { relay.current = load() }
        guard let context = relay.current else { return reply([:]) }
        stayAwake(context)
        replies[request.id] = reply
        context.objectForKeyedSubscript("tukiReceive").call(withArguments: [pairing, json])
    }

    private func state(_ name: String, _ id: String) -> [String: Any] {
        let fields: [String: Any] = ["state": name, "reply": id, "updatedAt": Int64(Date().timeIntervalSince1970 * 1000)]
        return ["view": (try? JSONSerialization.data(withJSONObject: fields)) ?? Data()]
    }

    // iOS allows about 30 seconds for each message. Hang up before it suspends Tuki,
    // so the next request starts with a connection that works.
    private func stayAwake(_ context: JSContext) {
        let previous = background
        let expire = relay.callback(for: context) { [weak self] in
            self?.relay.current?.objectForKeyedSubscript("tukiClose").call(withArguments: [])
            self?.rest()
        }
        background = UIApplication.shared.beginBackgroundTask(withName: "Watch", expirationHandler: expire)
        if previous != .invalid { UIApplication.shared.endBackgroundTask(previous) }
    }

    private func rest() {
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }

    func stop() {
        relay.current = nil
        for timer in timers.values { timer.invalidate() }
        timers = [:]
        for socket in sockets.values { socket.cancel() }
        sockets = [:]
        handlers = [:]
        for reply in replies.values { reply([:]) }
        replies = [:]
        rest()
    }

    private func load() -> JSContext? {
        guard let context = JSContext(),
              let file = Bundle.main.url(forResource: "watch", withExtension: "js", subdirectory: "public"),
              let script = try? String(contentsOf: file, encoding: .utf8) else { return nil }
        let host = JSValue(newObjectIn: context)!
        let publish: @convention(block) (String) -> Void = { [weak self, weak context] json in
            guard let context, self?.relay.current === context else { return }
            self?.publish(json)
        }
        let closed: @convention(block) (String) -> Void = { [weak self, weak context] reason in
            guard let context, self?.relay.current === context else { return }
            self?.closed(reason, context)
        }
        let wait: @convention(block) (JSValue, Double) -> Int = { [weak self] action, delay in
            self?.wait(action, delay) ?? 0
        }
        let cancel: @convention(block) (JSValue) -> Void = { [weak self] id in
            self?.timers.removeValue(forKey: Int(id.toInt32()))?.invalidate()
        }
        let connect: @convention(block) (JSValue, String) -> Int = { [weak self] socket, url in
            self?.connect(socket, url) ?? 0
        }
        let send: @convention(block) (Int, String) -> Void = { [weak self] id, text in
            self?.sockets[id]?.send(.string(text)) { _ in }
        }
        let hangUp: @convention(block) (Int) -> Void = { [weak self] id in
            self?.handlers[id] = nil
            self?.sockets.removeValue(forKey: id)?.cancel(with: .normalClosure, reason: nil)
        }
        host.setObject(publish, forKeyedSubscript: "publish" as NSString)
        host.setObject(closed, forKeyedSubscript: "closed" as NSString)
        host.setObject(connect, forKeyedSubscript: "connect" as NSString)
        host.setObject(send, forKeyedSubscript: "send" as NSString)
        host.setObject(hangUp, forKeyedSubscript: "hangUp" as NSString)
        context.setObject(host, forKeyedSubscript: "tukiHost" as NSString)
        context.setObject(wait, forKeyedSubscript: "setTimeout" as NSString)
        context.setObject(cancel, forKeyedSubscript: "clearTimeout" as NSString)
        // JavaScriptCore has no sockets of its own.
        context.evaluateScript("""
        globalThis.WebSocket = class {
          constructor(url) { this.id = tukiHost.connect(this, url); }
          send(text) { tukiHost.send(this.id, text); }
          close() { tukiHost.hangUp(this.id); }
        };
        """)
        context.evaluateScript(script)
        return context
    }

    private func wait(_ action: JSValue, _ delay: Double) -> Int {
        serial += 1
        let id = serial
        timers[id] = Timer.scheduledTimer(withTimeInterval: delay / 1000, repeats: false) { [weak self] _ in
            self?.timers[id] = nil
            action.call(withArguments: [])
        }
        return id
    }

    private func connect(_ socket: JSValue, _ url: String) -> Int {
        serial += 1
        let id = serial
        guard let url = URL(string: url) else { return id }
        var request = URLRequest(url: url)
        // The computer accepts phones from the app's own origin only.
        request.setValue("capacitor://localhost", forHTTPHeaderField: "Origin")
        let task = network.webSocketTask(with: request)
        task.maximumMessageSize = 64 * 1024 * 1024
        task.taskDescription = String(id)
        sockets[id] = task
        handlers[id] = socket
        task.resume()
        listen(task, id)
        return id
    }

    private func listen(_ task: URLSessionWebSocketTask, _ id: Int) {
        task.receive { [weak self] result in
            DispatchQueue.main.async {
                guard let self, self.sockets[id] === task else { return }
                guard case .success(let message) = result else { return self.lost(id, task.closeCode.rawValue) }
                if case .string(let text) = message {
                    self.handlers[id]?.invokeMethod("onmessage", withArguments: [["data": text]])
                }
                self.listen(task, id)
            }
        }
    }

    private func lost(_ id: Int, _ code: Int) {
        guard sockets.removeValue(forKey: id) != nil else { return }
        handlers.removeValue(forKey: id)?.invokeMethod("onclose", withArguments: [["code": code]])
    }

    func urlSession(_ session: URLSession, webSocketTask task: URLSessionWebSocketTask,
                    didOpenWithProtocol name: String?) {
        guard let id = task.taskDescription.flatMap(Int.init), sockets[id] === task else { return }
        handlers[id]?.invokeMethod("onopen", withArguments: [])
    }

    func urlSession(_ session: URLSession, webSocketTask task: URLSessionWebSocketTask,
                    didCloseWith code: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        if let id = task.taskDescription.flatMap(Int.init) { lost(id, code.rawValue) }
    }

    private func publish(_ json: String) {
        let data = Data(json.utf8)
        guard let update = WatchUpdate.decode(data) else { return }
        if let counts = update.counts { PhoneStatus.update(counts) }
        if let id = update.reply, let reply = replies.removeValue(forKey: id) {
            reply(["view": data])
        } else if WCSession.default.isReachable {
            WCSession.default.sendMessage(["view": data], replyHandler: nil, errorHandler: nil)
        }
    }

    private func closed(_ reason: String, _ context: JSContext) {
        if reason == "revoked" {
            _ = WatchAccess.save(nil)
            PhoneStatus.update(nil)
            // Let the relay tell the watch why before it goes away.
            DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: relay.callback(for: context) { self.stop() })
        } else if replies.isEmpty {
            // An iPhone that slept can report a quiet watch just as its next request arrives.
            DispatchQueue.main.async(execute: relay.callback(for: context) {
                if self.replies.isEmpty { self.stop() }
            })
        }
    }

    func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {}
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }
}
