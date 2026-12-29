import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        IdentityBridgeController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

private final class IdentityBridgeController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(NativeKeyWrapPlugin())
    }

    override func router() -> Router { DirectoryRouter() }
}

// The site ships one index.html per page. Resolve the file without redirecting
// the WebView: /d must still see the fragment from the original link.
private struct DirectoryRouter: Router {
    var basePath = ""

    func route(for path: String) -> String {
        let root = URL(fileURLWithPath: basePath, isDirectory: true).standardizedFileURL
        let file = root.appendingPathComponent(path).standardizedFileURL
        let home = root.appendingPathComponent("index.html").path
        guard file == root || file.path.hasPrefix(root.path + "/") else { return home }
        if !file.pathExtension.isEmpty { return file.path }
        let index = file.appendingPathComponent("index.html").path
        return FileManager.default.fileExists(atPath: index) ? index : home
    }
}
