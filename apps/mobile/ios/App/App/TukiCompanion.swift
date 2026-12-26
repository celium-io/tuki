import Capacitor
import UIKit

@objc(TukiCompanion)
final class TukiCompanion: CAPPlugin, CAPBridgedPlugin {
    let identifier = "TukiCompanion"
    let jsName = "TukiCompanion"
    let pluginMethods = ["watch", "setWatch", "status", "takeThread", "speak", "interrupt"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)!
    }
    private let reading = Reading()

    override func load() {
        WatchHost.shared.opened = { [weak self] in self?.notifyListeners("open", data: [:]) }
        NotificationCenter.default.addObserver(
            self, selector: #selector(quiet), name: UIApplication.willResignActiveNotification, object: nil
        )
    }

    @objc private func quiet() { reading.stop() }

    @objc func watch(_ call: CAPPluginCall) {
        call.resolve(["enabled": WatchAccess.pairing != nil])
    }

    @objc func setWatch(_ call: CAPPluginCall) {
        let pairing = call.getString("pairing")
        DispatchQueue.main.async {
            // A locked iPhone can hide the pairing from a page that reloads in the background.
            guard pairing != nil || UIApplication.shared.isProtectedDataAvailable else {
                call.reject("Unlock this iPhone first.")
                return
            }
            WatchHost.shared.stop()
            if pairing == nil { PhoneStatus.update(nil) }
            if WatchAccess.save(pairing) { call.resolve() } else { call.reject("Could not change watch access.") }
        }
    }

    @objc func status(_ call: CAPPluginCall) {
        let counts = try? JSONDecoder().decode(StatusCounts.self, from: Data((call.getString("counts") ?? "").utf8))
        DispatchQueue.main.async {
            if let counts, counts.isCurrent(), UIApplication.shared.applicationState == .active,
               WatchAccess.pairing != nil { PhoneStatus.update(counts) }
            call.resolve()
        }
    }

    @objc func takeThread(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let active = UIApplication.shared.applicationState == .active
            call.resolve((active ? WatchAccess.takeThread() : nil).map { ["threadId": $0] } ?? [:])
        }
    }

    @objc func speak(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard UIApplication.shared.applicationState == .active,
                  let text = call.getString("text"), !text.isEmpty else {
                call.reject("Open Tuki to listen.")
                return
            }
            self.reading.read(text) { completed in
                if completed { call.resolve() }
                else { call.reject("Reading stopped.") }
            }
        }
    }

    @objc func interrupt(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.reading.stop()
            call.resolve()
        }
    }
}
