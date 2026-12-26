import SwiftUI
import Capacitor

private final class PhoneController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(TukiCompanion())
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        PhoneController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
