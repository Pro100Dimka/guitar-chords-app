import AVFoundation
import AudioToolbox
import CryptoKit
import Darwin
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
    session.trace("Opening PCM decoder")
    let rate = try prepareStereo(url, file, session: session)
    session.trace("PCM ready, starting engine")
    let json = FTAnalyzeStems(folder.path, rate) { value in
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

  // Use AudioToolbox's explicit status and frame count for both CAF and
  // compressed imports. A short final read still contains valid samples.
  private static func prepareStereo(_ url: URL, _ destination: URL, session: ChordAnalysisSession) throws -> Int32 {
    func checkStatus(_ status: OSStatus, _ stage: String) throws {
      if status != noErr {
        session.trace("\(stage): OSStatus \(status)")
        throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
      }
    }
    func ioFailure(_ stage: String) -> NSError {
      let code = Int(errno)
      session.trace("\(stage): errno \(code)")
      return NSError(domain: NSPOSIXErrorDomain, code: code)
    }
    var opened: ExtAudioFileRef?
    try checkStatus(ExtAudioFileOpenURL(url as CFURL, &opened), "Open audio")
    guard let input = opened else { throw error("UnsupportedAudio") }
    defer { ExtAudioFileDispose(input) }
    var format = AudioStreamBasicDescription()
    var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    try checkStatus(ExtAudioFileGetProperty(input, kExtAudioFileProperty_FileDataFormat, &size, &format), "Read format")
    let rate = format.mSampleRate
    let channels = Int(format.mChannelsPerFrame)
    guard rate.isFinite, (8000...384000).contains(rate), (1...32).contains(channels),
          let client = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate,
                                     channels: format.mChannelsPerFrame, interleaved: true) else {
      throw error("UnsupportedAudio")
    }
    var length: Int64 = 0
    size = UInt32(MemoryLayout<Int64>.size)
    try checkStatus(ExtAudioFileGetProperty(input, kExtAudioFileProperty_FileLengthFrames, &size, &length), "Read length")
    guard length > 0 else { throw error("UnsupportedAudio") }
    guard Double(length) <= rate * 900 else { throw error("AudioTooLong") }
    let linear = format.mFormatID == kAudioFormatLinearPCM
    var stream = client.streamDescription.pointee
    try checkStatus(ExtAudioFileSetProperty(input, kExtAudioFileProperty_ClientDataFormat,
        UInt32(MemoryLayout<AudioStreamBasicDescription>.size), &stream), "Configure float PCM")
    let fd = Darwin.open(destination.path, O_WRONLY | O_CREAT | O_EXCL, S_IRUSR | S_IWUSR)
    guard fd >= 0 else { throw ioFailure("Create mix") }
    var closed = false
    defer { if !closed { _ = Darwin.close(fd) } }
    session.trace("Decoding \(length) frames, \(channels) channels, \(rate) Hz")
    let capacity = 4096
    var pcm = [Float](repeating: 0, count: capacity * channels)
    var stereo = [Float](repeating: 0, count: capacity * 2)
    var frames: Int64 = 0
    // PCM length is exact. AAC/MP3 length can be an estimate, so use the
    // decoder's EOF for compressed files instead of trimming their tails.
    while !linear || frames < length {
      try session.check()
      var count = linear ? UInt32(min(Int64(capacity), length - frames)) : UInt32(capacity)
      let requested = count
      let status = pcm.withUnsafeMutableBytes { (bytes: UnsafeMutableRawBufferPointer) -> OSStatus in
        var list = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
          mNumberChannels: format.mChannelsPerFrame, mDataByteSize: UInt32(bytes.count), mData: bytes.baseAddress))
        return ExtAudioFileRead(input, &count, &list)
      }
      if status != noErr { try checkStatus(status, "Decode at frame \(frames)") }
      guard count <= requested else { throw error("UnsupportedPcmFormat") }
      if count == 0 { break }
      guard Double(frames + Int64(count)) <= rate * 900 else { throw error("AudioTooLong") }
      for i in 0..<Int(count) {
        let offset = i * channels
        let left = pcm[offset]
        var right = channels == 1 ? left : pcm[offset + 1]
        if channels > 2 {
          for c in 2..<channels { right += pcm[offset + c] }
          right /= Float(channels - 1)
        }
        guard left.isFinite, right.isFinite else { throw error("UnsupportedPcmFormat") }
        stereo[2*i] = left
        stereo[2*i+1] = right
      }
      try stereo.withUnsafeBytes { bytes in
        let length = Int(count) * 2 * MemoryLayout<Float>.size
        var offset = 0
        while offset < length {
          let n = Darwin.write(fd, bytes.baseAddress!.advanced(by: offset), length - offset)
          if n < 0 && errno == EINTR { continue }
          guard n > 0 else { throw ioFailure("Write mix") }
          offset += n
        }
      }
      frames += Int64(count)
      session.report(Int(min(5, frames * 5 / length)))
    }
    closed = true
    guard Darwin.close(fd) == 0 else { throw ioFailure("Close mix") }
    if linear && frames != length {
      session.trace("Incomplete PCM: \(frames) of \(length)")
      throw error("AudioDecodeFailed")
    }
    guard Double(frames) >= rate else { throw error("AudioTooShort") }
    return Int32(rate.rounded())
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
