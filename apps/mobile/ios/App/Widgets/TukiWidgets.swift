import SwiftUI
import WidgetKit
#if os(iOS)
import ActivityKit
#endif

@main
struct TukiWidgets: WidgetBundle {
    var body: some Widget {
        SummaryWidget()
        #if os(iOS)
        RunWidget()
        #endif
    }
}

private struct Entry: TimelineEntry {
    let date: Date
    let counts: StatusCounts?
}

private struct StatusProvider: TimelineProvider {
    func placeholder(in context: Context) -> Entry {
        Entry(date: Date(), counts: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(Entry(date: Date(), counts: StatusStore.current()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        let counts = StatusStore.current()
        var entries = [Entry(date: Date(), counts: counts)]
        if let counts {
            entries.append(Entry(date: counts.expires, counts: nil))
        }
        completion(Timeline(entries: entries, policy: .never))
    }
}

private struct SummaryWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: StatusStore.kind, provider: StatusProvider()) { entry in
            if #available(iOS 17, watchOS 10, *) {
                SummaryView(counts: entry.counts)
                    .containerBackground(.background, for: .widget)
            } else {
                SummaryView(counts: entry.counts).padding()
            }
        }
        .configurationDisplayName("Tuki")
        .description("Check running threads and requests for input.")
        #if os(watchOS)
        .supportedFamilies([.accessoryRectangular, .accessoryCircular])
        #else
        .supportedFamilies([.systemSmall, .accessoryRectangular])
        #endif
    }
}

private struct SummaryView: View {
    @Environment(\.widgetFamily) private var family
    let counts: StatusCounts?

    var body: some View {
        #if os(watchOS)
        if family == .accessoryCircular {
            VStack(spacing: 0) {
                Image(systemName: "bell")
                Text(counts.map { String($0.waiting) } ?? "–").bold()
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(counts.map { "\($0.waiting) awaiting input" } ?? "Open Tuki")
            .privacySensitive()
        } else {
            SummaryLines(counts: counts)
        }
        #else
        if family == .systemSmall {
            VStack(alignment: .leading) {
                Text("Tuki").font(.headline).widgetAccentable()
                Spacer()
                SummaryLines(counts: counts)
                if let counts {
                    Text("\(counts.completed) finished")
                    Text(Date(timeIntervalSince1970: Double(counts.updatedAt) / 1000), style: .time)
                        .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .font(.caption).privacySensitive()
        } else {
            SummaryLines(counts: counts)
        }
        #endif
    }
}

private struct SummaryLines: View {
    let counts: StatusCounts?

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            if let counts {
                Text("\(counts.running) running").bold()
                Text("\(counts.waiting) awaiting input")
            } else {
                Text("Open Tuki").bold()
                Text("Refresh status")
            }
        }
        .font(.caption).lineLimit(1).minimumScaleFactor(0.75)
        .monospacedDigit().privacySensitive()
    }
}

#if os(iOS)
@available(iOS 16.2, *)
private struct RunWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RunActivity.self) { context in
            HStack {
                Text("Tuki").bold()
                Spacer()
                SummaryLines(counts: context.isStale ? nil : context.state)
            }.padding()
        } dynamicIsland: { context in
            let current = context.isStale ? nil : context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { Text("Tuki").bold() }
                DynamicIslandExpandedRegion(.trailing) { SummaryLines(counts: current) }
            } compactLeading: {
                Image(systemName: "bubble.left").accessibilityLabel("Tuki")
            } compactTrailing: {
                Text(current.map { String($0.running) } ?? "–").monospacedDigit()
                    .accessibilityLabel(current.map { "\($0.running) running" } ?? "Open Tuki")
            } minimal: {
                Image(systemName: current == nil ? "clock" : "bubble.left")
                    .accessibilityLabel(current.map { "Tuki, \($0.running) running" } ?? "Open Tuki")
            }
        }
    }
}
#endif
