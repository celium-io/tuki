import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @Environment(\.scenePhase) var phase

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .ignoresSafeArea(.container)
                .overlay {
                    if phase != .active {
                        Color(red: 0.031, green: 0.043, blue: 0.086).ignoresSafeArea()
                    }
                }
                .onOpenURL { url in
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}
