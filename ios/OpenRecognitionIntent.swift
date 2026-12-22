import ActivityKit
import AppIntents
import Foundation
import WidgetKit

@MainActor
enum RecognitionLaunch {
  static let notification = Notification.Name("FreeTuneRecognitionLaunch")
  private static let key = "FreeTuneRecognitionLaunchURL"
  private static let createdKey = "FreeTuneRecognitionLaunchDate"

  private static var pending: (id: String, song: [String: Any], date: Date)?

  static func save(_ song: [String: Any]) -> String {
    let id = UUID().uuidString
    pending = (id, song, Date())
    return id
  }

  static func take(_ id: String) -> [String: Any]? {
    guard let value = pending, value.id == id else { return nil }
    pending = nil
    return Date().timeIntervalSince(value.date) < 120 ? value.song : nil
  }

  private static var pendingURL: String? {
    guard let value = pending, Date().timeIntervalSince(value.date) < 120 else { return nil }
    return "freetune://recognize/result?autoStart=true&requestId=\(value.id)"
  }

  static func open(_ id: String) {
    guard pending?.id == id, let url = pendingURL else { return }
    UserDefaults.standard.set(url, forKey: key)
    UserDefaults.standard.set(Date(), forKey: createdKey)
    NotificationCenter.default.post(name: notification, object: url)
  }

  static func consume() -> String? {
    let url = UserDefaults.standard.string(forKey: key)
    let created = UserDefaults.standard.object(forKey: createdKey) as? Date
    UserDefaults.standard.removeObject(forKey: key)
    UserDefaults.standard.removeObject(forKey: createdKey)
    // The URL survives process restarts, but the recognized song lives in memory.
    guard let url, url == pendingURL else { return nil }
    return created.map { Date().timeIntervalSince($0) < 120 } == true ? url : nil
  }
}

@available(iOS 18.0, *)
struct RecognitionActivityAttributes: ActivityAttributes {
  static let controlKind = "com.freetune.recognition.playback"
  struct ContentState: Codable, Hashable { var listening: Bool }
}

// WidgetKit asks the extension for its value in a separate process. Keep a
// registration alive for the process lifetime so the state survives a reload.
// Only a transient display deadline is shared, never audio or control commands.
enum ListeningIndicator {
  private static let token: Int32? = {
    guard var id = Bundle.main.bundleIdentifier else { return nil }
    #if RECOGNITION_CONTROL
    guard id.hasSuffix(".RecognitionControl") else { return nil }
    id.removeLast(".RecognitionControl".count)
    #endif
    var handle: Int32 = 0
    guard notify_register_check(id + ".listening.v1", &handle) == 0 else { return nil }
    return handle
  }()

  private static var now: UInt64 { DispatchTime.now().uptimeNanoseconds }
  private static let lifetime: UInt64 = 40_000_000_000

  #if RECOGNITION_CONTROL
  static var active: Bool? {
    var deadline: UInt64 = 0
    guard let token, notify_get_state(token, &deadline) == 0, deadline != 0 else { return nil }
    let time = now
    return deadline > time && deadline - time <= lifetime
  }
  #else
  static func publish(_ active: Bool) {
    // Zero means no publisher. One explicitly signals stop even while the
    // system is still dismissing the previous Live Activity.
    if let token { _ = notify_set_state(token, active ? now + lifetime : 1) }
  }
  #endif
}

@available(iOS 18.0, *)
struct OpenRecognitionIntent: LiveActivityIntent {
  static var title: LocalizedStringResource = "Song found"
  static var openAppWhenRun: Bool { true }
  static var isDiscoverable: Bool { false }
  @Parameter(title: "Request") var requestID: String
  init() {}
  init(_ id: String) { requestID = id }

  @MainActor
  func perform() async throws -> some IntentResult {
    RecognitionLaunch.open(requestID)
    return .result()
  }
}

@available(iOS 18.0, *)
struct StopRecognitionIntent: LiveActivityIntent {
  static var title: LocalizedStringResource = "Stop"
  static var isDiscoverable: Bool { false }
  @MainActor
  func perform() async throws -> some IntentResult {
    #if !RECOGNITION_CONTROL
    await RecognizeSongIntent.stop()
    #endif
    return .result()
  }
}

@available(iOS 18.0, *)
struct RecognizeSongIntent: SetValueIntent, AudioRecordingIntent, LiveActivityIntent {
  static var title: LocalizedStringResource = "Recognize with microphone"
  static var openAppWhenRun: Bool { false }
  @Parameter(title: "Listening…") var value: Bool

  #if !RECOGNITION_CONTROL
  @MainActor private static var current: SongRecognition?
  @MainActor private static var activity: Activity<RecognitionActivityAttributes>?

  @MainActor private static func refresh(listening: Bool) {
    ListeningIndicator.publish(listening)
    ControlCenter.shared.reloadControls(ofKind: RecognitionActivityAttributes.controlKind)
  }

  @MainActor static func stop() async {
    let active = activity
    activity = nil
    current?.stopControl()
    current = nil
    refresh(listening: false)
    await active?.end(nil, dismissalPolicy: .immediate)
  }

  // A stopped toggle completes successfully without launching the result screen.
  private static func stopped() -> IntentResultContainer<Never, OpenRecognitionIntent, Never, Never> {
    var result: IntentResultContainer<Never, OpenRecognitionIntent, Never, Never> =
      .result(opensIntent: OpenRecognitionIntent())
    result.opensIntent = nil
    return result
  }
  #endif

  @MainActor
  func perform() async throws -> IntentResultContainer<Never, OpenRecognitionIntent, Never, Never> {
    #if RECOGNITION_CONTROL
    // LiveActivityIntent is executed in the containing application.
    throw NSError(domain: "RecognitionUnavailable", code: 1)
    #else
    // A second tap can arrive before WidgetKit has refreshed the first value.
    if !value || Self.current != nil {
      await Self.stop()
      return Self.stopped()
    }
    let recognizer = SongRecognition()
    Self.current = recognizer
    defer {
      if Self.current === recognizer {
        Self.current = nil
        Self.refresh(listening: false)
      }
    }
    let allowed = await recognizer.requestControlPermission()
    guard Self.current === recognizer else { return Self.stopped() }
    guard allowed else {
      throw NSError(domain: "MicrophonePermissionDenied", code: 1, userInfo: [
        NSLocalizedDescriptionKey: RecognitionNotice.text("Allow microphone access in Settings", "Разрешите доступ к микрофону в настройках", "Дозвольте доступ до мікрофона в налаштуваннях")
      ])
    }
    try Task.checkCancellation()
    let live = try Activity.request(attributes: RecognitionActivityAttributes(),
      content: ActivityContent(state: .init(listening: true), staleDate: Date().addingTimeInterval(40)), pushType: nil)
    Self.activity = live
    Self.refresh(listening: true)
    let timeout = Task {
      try await Task.sleep(nanoseconds: 36_000_000_000)
      recognizer.stopControl()
    }
    defer { timeout.cancel() }
    let result: [String: Any]?
    do {
      result = try await withTaskCancellationHandler(operation: {
        try await recognizer.recognizeFromControl()
      }, onCancel: { recognizer.stopControl() })
    } catch {
      guard Self.current === recognizer else { return Self.stopped() }
      Self.activity = nil
      await live.end(nil, dismissalPolicy: .immediate)
      guard Self.current === recognizer else { return Self.stopped() }
      throw error
    }
    guard Self.current === recognizer else { return Self.stopped() }
    Self.activity = nil
    await live.end(nil, dismissalPolicy: .immediate)
    guard Self.current === recognizer else { return Self.stopped() }
    try Task.checkCancellation()
    guard let song = result, let title = song["title"] as? String, !title.isEmpty else {
      throw NSError(domain: "SongNotFound", code: 1, userInfo: [
        NSLocalizedDescriptionKey: RecognitionNotice.text("Song not found", "Песня не найдена", "Пісню не знайдено")
      ])
    }
    return .result(opensIntent: OpenRecognitionIntent(RecognitionLaunch.save(song)))
    #endif
  }
}
