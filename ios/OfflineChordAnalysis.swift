import AVFoundation
import CryptoKit
import Foundation
import React

@objc(OfflineChordAnalysis)
final class OfflineChordAnalysis: NSObject, RCTBridgeModule {
  static func moduleName() -> String! { "OfflineChordAnalysis" }
  @objc static func requiresMainQueueSetup() -> Bool { false }
  @objc weak var bridge: RCTBridge?
  @objc weak var callableJSModules: RCTCallableJSModules?
  private let control = DispatchQueue(label: "chord.analysis.control")
  private let worker = DispatchQueue(label: "chord.analysis.worker", qos: .userInitiated)
  @objc var methodQueue: DispatchQueue! { control }
  private let fileWorkers: OperationQueue = {
    let queue = OperationQueue()
    queue.name = "chord.analysis.files"
    queue.qualityOfService = .userInitiated
    queue.maxConcurrentOperationCount = 2
    return queue
  }()
  private var active: ChordAnalysisSession?
  private var invalidated = false

  @objc func analyzeFile(_ uri: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard !invalidated else { reject("AnalysisUnsupported", "Module unavailable", nil); return }
    guard active == nil, fileWorkers.operationCount < 4 else { reject("Busy", "Analysis is already running", nil); return }
    guard let url = URL(string: uri), url.isFileURL else {
      reject("FileUnavailable", "Choose a local audio file", nil); return
    }
    let started = ProcessInfo.processInfo.systemUptime
    let session = ChordAnalysisSession { [weak self] value in
      let args: [Any] = ["FreeTuneAnalysisProgress", value]
      if let modules = self?.callableJSModules {
        modules.invokeModule("RCTDeviceEventEmitter", method: "emit", withArgs: args)
      } else {
        self?.bridge?.enqueueJSCall("RCTDeviceEventEmitter.emit", args: args)
      }
    }
    active = session
    let operation = BlockOperation {
      session.didStart()
      session.trace("Preparing audio")
      let scoped = url.startAccessingSecurityScopedResource()
      var result: [String: Any]?
      var failure: Error?
      do {
        try session.check()
        let coordinator = NSFileCoordinator(filePresenter: nil)
        session.attach(coordinator)
        var coordinationError: NSError?
        coordinator.coordinate(readingItemAt: url, options: .withoutChanges, error: &coordinationError) { localURL in
          do { result = try Self.decodeFile(localURL, session: session) }
          catch { failure = error }
        }
        try session.check()
        if let failure = failure { throw failure }
        guard coordinationError == nil, result != nil else { throw Self.error("FileUnavailable") }
        result?["elapsedMs"] = (ProcessInfo.processInfo.systemUptime - started) * 1000
      } catch {
        failure = error
        let cause = error as NSError
        session.trace("Failed: \(cause.domain) \(cause.code)")
      }
      session.detach()
      if scoped { url.stopAccessingSecurityScopedResource() }
      session.complete(result, error: failure)
    }
    session.attach(operation)
    fileWorkers.addOperation(operation)
    worker.async {
      var result: [String: Any]?
      var failure: Error?
      do { result = try session.awaitResult() } catch { failure = error }
      self.control.async {
        // An abandoned provider owns only its session and cannot publish a late result.
        if self.active === session { self.active = nil }
        do { try session.check() } catch { failure = error }
        if let failure = failure {
          let code = (failure as NSError).domain
          let known = ["Cancelled", "Busy", "FileReadTimeout", "FileUnavailable", "AudioTooShort", "AudioTooLong", "UnsupportedAudio", "UnsupportedPcmFormat", "AudioAnalysisFailed"]
          let message = known.contains(code) ? code : "AudioDecodeFailed"
          reject(message, message, failure)
        } else { resolve(result) }
      }
    }
  }

  @objc func cancel(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let session = active else { resolve(nil); return }
    session.stop()
    // Wait for logical detachment. A blocked provider retains its own core until cleanup.
    worker.async { self.control.async { resolve(nil) } }
  }

  @objc func invalidate() {
    control.async {
      self.invalidated = true
      self.active?.stop()
      self.fileWorkers.cancelAllOperations()
    }
  }
  deinit { active?.stop(); fileWorkers.cancelAllOperations() }

  private static func error(_ code: String) -> NSError { NSError(domain: code, code: 1) }

  private static func decodeFile(_ url: URL, session: ChordAnalysisSession) throws -> [String: Any] {
    try session.check()
    let audio = try AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false)
    let format = audio.processingFormat
    guard format.sampleRate.isFinite, (8000...384000).contains(format.sampleRate),
          (1...32).contains(format.channelCount), audio.length > 0,
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4096) else {
      throw error("UnsupportedAudio")
    }
    let duration = Double(audio.length) / format.sampleRate
    guard duration <= 900 else { throw error("AudioTooLong") }
    guard duration >= 1 else { throw error("AudioTooShort") }
    let fm = FileManager.default
    let folder = fm.temporaryDirectory.appendingPathComponent("stems-" + UUID().uuidString)
    try fm.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? fm.removeItem(at: folder) }
    session.trace("Checking cache")
    session.report(0)
    let cache = try scoreCache(url, session: session)
    if let cache, let data = try? Data(contentsOf: cache),
       let saved = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
       saved["stemScore"] != nil {
      session.report(100)
      return saved
    }

    let file = folder.appendingPathComponent("mix.f32")
    guard fm.createFile(atPath: file.path, contents: nil) else { throw error("FileUnavailable") }
    let output = try FileHandle(forWritingTo: file)
    do {
      var frames: Int64 = 0
      let channels = Int(format.channelCount)
      var stereo = [Float](repeating: 0, count: Int(buffer.frameCapacity) * 2)
      while true {
        try session.check()
        try audio.read(into: buffer)
        let count = Int(buffer.frameLength)
        if count == 0 { break }
        frames += Int64(count)
        session.report(Int(min(5, frames * 5 / audio.length)))
        guard Double(frames) <= format.sampleRate * 900 else { throw error("AudioTooLong") }
        guard let pcm = buffer.floatChannelData else { throw error("UnsupportedPcmFormat") }
        for i in 0..<count {
          let left = pcm[0][i]
          var right = left
          if channels > 1 {
            right = pcm[1][i]
            if channels > 2 {
              for channel in 2..<channels { right += pcm[channel][i] }
              right /= Float(channels - 1)
            }
          }
          guard left.isFinite, right.isFinite else { throw error("UnsupportedPcmFormat") }
          stereo[2*i] = left
          stereo[2*i+1] = right
        }
        try stereo.withUnsafeBytes { bytes in
          try output.write(contentsOf: Data(bytes: bytes.baseAddress!, count: count * 8))
        }
      }
      try output.close()
      guard Double(frames) >= format.sampleRate else { throw error("AudioTooShort") }
    } catch {
      try? output.close()
      throw error
    }
    session.trace("PCM ready, starting engine")
    let json = FTAnalyzeStems(folder.path, Int32(format.sampleRate.rounded())) { value in
      do { try session.check() } catch { return false }
      if value >= 0 { session.report(5 + Int(value) * 94 / 100) }
      return true
    }
    try session.check()
    guard let json, let data = json.data(using: .utf8),
          let result = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          result["stemScore"] != nil else { throw error("AudioAnalysisFailed") }
    session.report(100)
    session.trace("Score decoded")
    if let cache, data.count <= 8_388_608 {
      let dir = cache.deletingLastPathComponent()
      try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
      try? data.write(to: cache, options: .atomic)
      if let entries = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey]) {
        func date(_ path: URL) -> Date {
          (try? path.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
        }
        for old in entries.filter({ $0.pathExtension == "json" && $0 != cache })
          .sorted(by: { date($0) > date($1) }).dropFirst(7) { try? fm.removeItem(at: old) }
      }
    }
    return result
  }

  private static func scoreCache(_ url: URL, session: ChordAnalysisSession) throws -> URL? {
    guard let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
          let version = Bundle.main.url(forResource: "stem-version", withExtension: "txt"),
          let stamp = try? Data(contentsOf: version),
          let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
          size <= 256 * 1024 * 1024, let file = try? FileHandle(forReadingFrom: url) else { return nil }
    defer { try? file.close() }
    var hash = SHA256()
    hash.update(data: stamp)
    var remaining = size
    while remaining > 0 {
      try session.check()
      guard let bytes = try? file.read(upToCount: min(remaining, 131072)), !bytes.isEmpty else { return nil }
      remaining -= bytes.count
      hash.update(data: bytes)
    }
    let name = hash.finalize().map { String(format: "%02x", $0) }.joined()
    return dir.appendingPathComponent("stem-scores").appendingPathComponent(name + ".json")
  }
}

private final class ChordAnalysisSession {
  private static let cancellation = DispatchQueue(label: "chord.analysis.cancel")
  private let lock = NSLock()
  private let started = DispatchSemaphore(value: 0)
  private let completed = DispatchSemaphore(value: 0)
  private var failureCode: String?
  private var coordinator: NSFileCoordinator?
  private weak var operation: BlockOperation?
  private var result: [String: Any]?
  private var failure: Error?

  private let progress: (Int) -> Void
  private var percent = -1
  private var stage = ""
  func trace(_ message: String) {
    guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
    stage += message + "\n"
    try? stage.write(to: docs.appendingPathComponent("FreeTune-import.txt"), atomically: true, encoding: .utf8)
  }
  init(progress: @escaping (Int) -> Void) { self.progress = progress }
  func report(_ value: Int) {
    if value > percent {
      percent = value
      progress(value)
    }
  }

  func check() throws {
    lock.lock()
    let code = failureCode
    lock.unlock()
    if let code = code { throw NSError(domain: code, code: 1) }
  }

  func stop(code: String = "Cancelled") {
    lock.lock()
    guard failureCode == nil else { lock.unlock(); return }
    failureCode = code
    let pending = coordinator
    let task = operation
    lock.unlock()
    task?.cancel()
    started.signal()
    completed.signal()
    if let pending = pending { Self.cancellation.async { pending.cancel() } }
  }

  func attach(_ value: NSFileCoordinator) {
    lock.lock()
    coordinator = value
    let stopped = failureCode != nil
    lock.unlock()
    if stopped { value.cancel() }
  }

  func attach(_ value: BlockOperation) {
    lock.lock()
    operation = value
    let stopped = failureCode != nil
    lock.unlock()
    if stopped { value.cancel() }
  }

  func didStart() { started.signal() }
  func detach() { lock.lock(); coordinator = nil; lock.unlock() }

  func complete(_ value: [String: Any]?, error: Error?) {
    lock.lock()
    if failureCode == nil { result = value; failure = error }
    lock.unlock()
    completed.signal()
  }

  func awaitResult() throws -> [String: Any] {
    if started.wait(timeout: .now() + 1) != .success { stop(code: "Busy") }
    try check()
    if completed.wait(timeout: .now() + 1800) != .success { stop(code: "FileReadTimeout") }
    try check()
    lock.lock()
    let value = result
    let error = failure
    lock.unlock()
    if let error = error { throw error }
    guard let value = value else { throw NSError(domain: "AudioDecodeFailed", code: 1) }
    return value
  }
}
