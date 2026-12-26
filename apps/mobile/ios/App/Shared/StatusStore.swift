import Foundation
import WidgetKit

enum StatusStore {
    static let kind = "TukiStatus"
    private static let file = FileManager.default
        .containerURL(forSecurityApplicationGroupIdentifier: "group.run.tuki.mobile.status")?
        .appendingPathComponent("counts.json")

    static func current() -> StatusCounts? {
        guard let file, let data = try? Data(contentsOf: file),
              let counts = try? JSONDecoder().decode(StatusCounts.self, from: data),
              counts.isCurrent() else { return nil }
        return counts
    }

    static func save(_ counts: StatusCounts?) {
        guard let file else { return }
        if let counts, counts.isCurrent() {
            guard counts.needsUpdate(since: current()) else { return }
            try? JSONEncoder().encode(counts).write(to: file, options: .atomic)
        } else {
            guard FileManager.default.fileExists(atPath: file.path) else { return }
            try? FileManager.default.removeItem(at: file)
        }
        WidgetCenter.shared.reloadTimelines(ofKind: kind)
    }
}
