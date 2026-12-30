import Tauri
import UIKit
import WebKit

class WindowScenePlugin: Plugin {
  override func load(webview: WKWebView) {
    NotificationCenter.default.addObserver(
      self, selector: #selector(restoreRootController), name: UIScene.willConnectNotification,
      object: nil)
  }

  @objc private func restoreRootController() {
    guard let root = manager.viewController, let window = root.viewIfLoaded?.window,
      window.windowScene != nil
    else {
      return
    }
    NotificationCenter.default.removeObserver(self)
    window.rootViewController = nil
    window.rootViewController = root
  }
}

@_cdecl("init_plugin_window_scene")
func initWindowScenePlugin() -> Plugin {
  return WindowScenePlugin()
}
