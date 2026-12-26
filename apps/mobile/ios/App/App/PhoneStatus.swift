import ActivityKit
import UIKit
import WatchConnectivity

// Counts for widgets, complications and the Live Activity. Nothing else leaves the app.
enum PhoneStatus {
    private static var previous: StatusCounts?
    private static var running = false
    private static var activityUpdate: Task<Void, Never>?

    static func update(_ counts: StatusCounts?) {
        guard counts == nil || counts?.needsUpdate(since: previous) == true else { return }
        previous = counts
        StatusStore.save(counts)
        if #available(iOS 16.2, *) { trackRun(counts) }
        let session = WCSession.isSupported() ? WCSession.default : nil
        guard let session, session.activationState == .activated, session.isPaired, session.isWatchAppInstalled,
              let data = try? JSONEncoder().encode(counts) else { return }
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        try? session.updateApplicationContext(["counts": data, "updatedAt": counts?.updatedAt ?? now])
    }

    @available(iOS 16.2, *)
    private static func trackRun(_ counts: StatusCounts?) {
        let active = (counts?.running ?? 0) > 0
        // A new Live Activity covers the watch app with an alert. The watch already shows the run.
        let starting = active && !running && !(WCSession.isSupported() && WCSession.default.isReachable)
        running = active
        let last = activityUpdate
        // Finish the old run before a new one starts, including after process restoration.
        activityUpdate = Task { @MainActor in
            await last?.value
            let activities = Activity<RunActivity>.activities
            guard let counts, active, counts.isCurrent() else {
                for activity in activities { await activity.end(nil, dismissalPolicy: .immediate) }
                return
            }
            let content = ActivityContent(state: counts, staleDate: counts.expires)
            if let existing = activities.first {
                await existing.update(content)
            } else if starting, ActivityAuthorizationInfo().areActivitiesEnabled,
                      UIApplication.shared.applicationState == .active {
                _ = try? Activity.request(attributes: RunActivity(), content: content, pushType: nil)
            }
        }
    }
}
