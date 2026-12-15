import UIKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
  var window: UIWindow?
  var guitarPortrait = false

  func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
    guitarPortrait ? .portrait : .allButUpsideDown
  }

  var reactNativeDelegate: ReactNativeDelegate?
  var reactNativeFactory: RCTReactNativeFactory?
  private var recognitionLaunchObserver: NSObjectProtocol?

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

    window = UIWindow(frame: UIScreen.main.bounds)

    recognitionLaunchObserver = NotificationCenter.default.addObserver(
      forName: RecognitionLaunch.notification, object: nil, queue: .main
    ) { notification in
      guard let value = notification.object as? String, let url = URL(string: value) else { return }
      _ = RCTLinkingManager.application(application, open: url, options: [:])
    }

    factory.startReactNative(
      withModuleName: "freetune",
      in: window,
      launchOptions: launchOptions
    )

    return true
  }
}

@objc(ScreenOrientation)
class ScreenOrientation: NSObject, RCTInvalidating {
  @objc static func requiresMainQueueSetup() -> Bool { true }

  @objc func setPortrait(_ enabled: Bool) {
    DispatchQueue.main.async {
      guard let delegate = UIApplication.shared.delegate as? AppDelegate,
            let window = delegate.window,
            let scene = window.windowScene else { return }
      delegate.guitarPortrait = enabled
      if #available(iOS 16.0, *) {
        window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
        window.rootViewController?.presentedViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: enabled ? .portrait : .allButUpsideDown))
      }
    }
  }

  @objc func invalidate() { setPortrait(false) }
}

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func sourceURL(for bridge: RCTBridge) -> URL? {
    self.bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    let metroHost = Bundle.main.object(forInfoDictionaryKey: "FreeTuneMetroHost") as? String
    if metroHost == nil, let embeddedBundle = Bundle.main.url(forResource: "main", withExtension: "jsbundle") {
      return embeddedBundle
    }
    let settings = RCTBundleURLProvider.sharedSettings()
    if settings.jsLocation == nil, let metroHost {
      settings.jsLocation = metroHost
    }
    return settings.jsBundleURL(forBundleRoot: "index")
#else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}
