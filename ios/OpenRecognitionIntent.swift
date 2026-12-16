import ActivityKit
import AppIntents
import Foundation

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

  static func open(_ id: String) {
    guard pending?.id == id else { return }
    let url = "freetune://recognize/result?autoStart=true&requestId=\(id)"
    UserDefaults.standard.set(url, forKey: key)
    UserDefaults.standard.set(Date(), forKey: createdKey)
    NotificationCenter.default.post(name: notification, object: url)
  }

  static func consume() -> String? {
    let url = UserDefaults.standard.string(forKey: key)
    let created = UserDefaults.standard.object(forKey: createdKey) as? Date
    UserDefaults.standard.removeObject(forKey: key)
    UserDefaults.standard.removeObject(forKey: createdKey)
    return created.map { Date().timeIntervalSince($0) < 120 } == true ? url : nil
  }
}

@available(iOS 18.0, *)
struct RecognitionActivityAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable { var listening: Bool }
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
    RecognizeSongIntent.current?.stopControl()
    #endif
    return .result()
  }
}

@available(iOS 18.0, *)
struct RecognizeSongIntent: AudioRecordingIntent, LiveActivityIntent {
  static var title: LocalizedStringResource = "Recognize with microphone"
  static var openAppWhenRun: Bool { false }
  #if !RECOGNITION_CONTROL
  @MainActor static var current: SongRecognition?
  #endif

  @MainActor
  func perform() async throws -> IntentResultContainer<Never, OpenRecognitionIntent, Never, Never> {
    #if RECOGNITION_CONTROL
    // LiveActivityIntent is executed in the containing application.
    throw NSError(domain: "RecognitionUnavailable", code: 1)
    #else
    guard Self.current == nil else { throw NSError(domain: "Busy", code: 1) }
    let recognizer = SongRecognition()
    Self.current = recognizer
    defer { Self.current = nil }
    guard await recognizer.requestControlPermission() else {
      throw NSError(domain: "MicrophonePermissionDenied", code: 1, userInfo: [
        NSLocalizedDescriptionKey: RecognitionNotice.text("Allow microphone access in Settings", "Разрешите доступ к микрофону в настройках", "Дозвольте доступ до мікрофона в налаштуваннях")
      ])
    }
    try Task.checkCancellation()
    let activity = try Activity.request(attributes: RecognitionActivityAttributes(),
      content: ActivityContent(state: .init(listening: true), staleDate: Date().addingTimeInterval(40)), pushType: nil)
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
      await activity.end(nil, dismissalPolicy: .immediate)
      throw error
    }
    await activity.end(nil, dismissalPolicy: .immediate)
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
