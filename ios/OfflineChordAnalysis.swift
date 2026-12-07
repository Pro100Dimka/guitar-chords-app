import AVFoundation
import Foundation
import React

@objc(OfflineChordAnalysis)
final class OfflineChordAnalysis: NSObject, RCTBridgeModule {
  static func moduleName() -> String! { "OfflineChordAnalysis" }
  @objc static func requiresMainQueueSetup() -> Bool { false }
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
    let session = ChordAnalysisSession()
    active = session
    let operation = BlockOperation {
      session.didStart()
      let scoped = url.startAccessingSecurityScopedResource()
      var result: [String: Any]?
      var failure: Error?
      do {
        try session.check()
        let coordinator = NSFileCoordinator(filePresenter: nil)
        session.attach(coordinator)
        var coordinationError: NSError?
        coordinator.coordinate(readingItemAt: url, options: .withoutChanges, error: &coordinationError) { localURL in
          do {
            var analysis = try Self.decodeFile(localURL, session: session)
            if analysis["stereoNoteEvidence"] != nil,
               let parts = try? Self.decodeStereoParts(localURL, session: session),
               !parts.isEmpty {
              analysis["guitarParts"] = parts
            }
            result = analysis
          }
          catch { failure = error }
        }
        try session.check()
        if let failure = failure { throw failure }
        guard coordinationError == nil, result != nil else { throw Self.error("FileUnavailable") }
        result?["elapsedMs"] = (ProcessInfo.processInfo.systemUptime - started) * 1000
      } catch { failure = error }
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

  private static func decodeStereoParts(
    _ url: URL, session: ChordAnalysisSession
  ) throws -> [[String: Any]] {
    try session.check()
    let file = try AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false)
    let format = file.processingFormat
    let rate = format.sampleRate
    let duration = Double(file.length) / rate
    guard format.channelCount == 2, rate.isFinite, (8000...384000).contains(rate),
          (1...900).contains(duration),
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4096) else { return [] }

    var left: [Int16] = []
    var right: [Int16] = []
    let capacity = Int((duration * 16000).rounded(.up))
    left.reserveCapacity(capacity)
    right.reserveCapacity(capacity)
    let lhs = ChordPCMStream(rate: rate) { samples, count in
      try session.check()
      left.append(contentsOf: samples.prefix(count))
    }
    let rhs = ChordPCMStream(rate: rate) { samples, count in
      try session.check()
      right.append(contentsOf: samples.prefix(count))
    }
    while file.framePosition < file.length {
      try session.check()
      try file.read(into: buffer, frameCount: 4096)
      guard buffer.frameLength > 0, let samples = buffer.floatChannelData else { return [] }
      for i in 0..<Int(buffer.frameLength) {
        let l = Double(samples[0][i])
        let r = Double(samples[1][i])
        guard l.isFinite && r.isFinite else { return [] }
        try lhs.append(l * 32768)
        try rhs.append(r * 32768)
      }
    }
    try lhs.finish()
    try rhs.finish()
    try session.check()
    guard left.count == right.count else { return [] }
    let json = left.withUnsafeBufferPointer { l in
      right.withUnsafeBufferPointer { r in
        freetune_chords_stereo_parts(l.baseAddress, r.baseAddress, UInt(l.count))
      }
    }
    guard let json = json else { return [] }
    defer { freetune_fingerprint_free(json) }
    guard let value = String(validatingUTF8: json), let data = value.data(using: .utf8) else { return [] }
    return (try JSONSerialization.jsonObject(with: data) as? [[String: Any]]) ?? []
  }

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
    let pannedChannel: Int? = format.channelCount == 2
      ? (try? preferredRhythmChannel(audio, buffer: buffer, session: session))
      : nil
    try session.check()
    guard let analyzer = freetune_chords_new() else { throw error("AudioAnalysisFailed") }
    let sideAnalyzer = format.channelCount == 2 ? freetune_chords_new() : nil
    let filteredAnalyzer = sideAnalyzer == nil ? nil
      : pannedChannel == nil ? freetune_chords_new_filtered_side() : freetune_chords_new()
    defer {
      freetune_chords_free(analyzer)
      if let sideAnalyzer = sideAnalyzer { freetune_chords_free(sideAnalyzer) }
      if let filteredAnalyzer = filteredAnalyzer { freetune_chords_free(filteredAnalyzer) }
    }
    let stream = ChordPCMStream(rate: format.sampleRate) { samples, count in
      try session.check()
      let status = samples.withUnsafeBufferPointer { freetune_chords_push(analyzer, $0.baseAddress, UInt(count)) }
      if status == 1 { throw error("AudioTooLong") }
      guard status == 0 else { throw error("AudioAnalysisFailed") }
    }
    var filteredFailed = false
    let sideStream = sideAnalyzer.map { side in
      ChordPCMStream(rate: format.sampleRate) { samples, count in
        try session.check()
        let status = samples.withUnsafeBufferPointer {
          freetune_chords_push(side, $0.baseAddress, UInt(count))
        }
        guard status == 0 else { throw error("AudioAnalysisFailed") }
        if pannedChannel == nil, let filteredAnalyzer = filteredAnalyzer, !filteredFailed {
          filteredFailed = samples.withUnsafeBufferPointer {
            freetune_chords_push(filteredAnalyzer, $0.baseAddress, UInt(count))
          } != 0
        }
      }
    }
    let pannedStream = pannedChannel.flatMap { _ in
      filteredAnalyzer.map { filtered in
        ChordPCMStream(rate: format.sampleRate) { samples, count in
          try session.check()
          let status = samples.withUnsafeBufferPointer {
            freetune_chords_push(filtered, $0.baseAddress, UInt(count))
          }
          guard status == 0 else { throw error("AudioAnalysisFailed") }
        }
      }
    }
    var pannedLow = 0.0
    var pannedBand = 0.0
    let pannedHighPass = 1 - exp(-2 * Double.pi * 125 / format.sampleRate)
    let pannedLowPass = 1 - exp(-2 * Double.pi * 4300 / format.sampleRate)
    var sideFailed = false
    var sidePeak = 0.0
    var lowSide = 0.0
    let sideFilter = 1 - exp(-2 * Double.pi * 140 / format.sampleRate)
    while audio.framePosition < audio.length {
      try session.check()
      try audio.read(into: buffer, frameCount: 4096)
      guard buffer.frameLength > 0 else { throw error("AudioDecodeFailed") }
      guard let samples = buffer.floatChannelData else { throw error("UnsupportedPcmFormat") }
      for frame in 0..<Int(buffer.frameLength) {
        if (frame & 2047) == 0 { try session.check() }
        var mono = 0.0
        for channel in 0..<Int(format.channelCount) {
          let value = Double(samples[channel][frame])
          guard value.isFinite else { throw error("UnsupportedPcmFormat") }
          mono += value
        }
        try stream.append(mono / Double(format.channelCount) * 32768)
        if let sideStream = sideStream, !sideFailed {
          let side = (Double(samples[0][frame]) - Double(samples[1][frame])) * 0.5
          lowSide += sideFilter * (side - lowSide)
          let highSide = side - lowSide
          sidePeak = max(sidePeak, abs(highSide))
          do { try sideStream.append(highSide * 32768) }
          catch { sideFailed = true }
        }
        if let pannedChannel = pannedChannel, let pannedStream = pannedStream, !filteredFailed {
          let sample = Double(samples[pannedChannel][frame])
          pannedLow += pannedHighPass * (sample - pannedLow)
          pannedBand += pannedLowPass * (sample - pannedLow - pannedBand)
          do { try pannedStream.append(pannedBand * 32768) }
          catch { filteredFailed = true }
        }
      }
    }
    try stream.finish()
    if let pannedStream = pannedStream, !filteredFailed {
      do { try pannedStream.finish() }
      catch { filteredFailed = true }
    }
    try session.check()
    guard stream.outputFrames >= 16000 else { throw error("AudioTooShort") }
    var result = try analysisJSON(analyzer)
    if let sideAnalyzer = sideAnalyzer, let sideStream = sideStream,
       !sideFailed, sidePeak >= 0.005 {
      if let evidence = try? finishSide(sideStream, analyzer: sideAnalyzer, session: session),
         let noteEvents = evidence["noteEvents"], let version = evidence["noteEventsVersion"],
         let truncated = evidence["noteEventsTruncated"] {
        var sideMetrics: [String: Any] = [
          "noteEvents": noteEvents, "noteEventsVersion": version, "noteEventsTruncated": truncated
        ]
        sideMetrics["transients"] = evidence["transients"]
        sideMetrics["lowOctaveSupport"] = evidence["lowOctaveSupport"]
        result["stereoNoteEvidence"] = sideMetrics
        if let filteredAnalyzer = filteredAnalyzer, !filteredFailed,
           let filtered = try? analysisJSON(filteredAnalyzer),
           let filteredEvents = filtered["noteEvents"],
           let filteredVersion = filtered["noteEventsVersion"],
           let filteredTruncated = filtered["noteEventsTruncated"] {
          let key = pannedChannel == nil ? "filteredStereoNoteEvidence" : "pannedChannelNoteEvidence"
          var metrics: [String: Any] = [
            "noteEvents": filteredEvents, "noteEventsVersion": filteredVersion,
            "noteEventsTruncated": filteredTruncated
          ]
          metrics["transients"] = filtered["transients"]
          metrics["lowOctaveSupport"] = filtered["lowOctaveSupport"]
          result[key] = metrics
        }
      }
    }
    try session.check()
    return result
  }

  private static func preferredRhythmChannel(
    _ audio: AVAudioFile, buffer: AVAudioPCMBuffer, session: ChordAnalysisSession
  ) throws -> Int? {
    let rate = audio.processingFormat.sampleRate
    guard audio.length >= AVAudioFramePosition(rate * 25) else { return nil }
    defer { audio.framePosition = 0 }
    let high = 1 - exp(-2 * Double.pi * 125 / rate)
    let low = 1 - exp(-2 * Double.pi * 500 / rate)
    var selected: Int?
    var agreements = 0
    for probe in 0..<5 {
      try session.check()
      audio.framePosition = audio.length * AVAudioFramePosition(probe) / 5
      var left = 0.0
      var right = 0.0
      var lowLeft = 0.0
      var lowRight = 0.0
      var bandLeft = 0.0
      var bandRight = 0.0
      var remaining = Int(rate * 4)
      while remaining > 0 {
        try session.check()
        try audio.read(into: buffer, frameCount: AVAudioFrameCount(min(remaining, 4096)))
        let frames = Int(buffer.frameLength)
        guard frames > 0, let samples = buffer.floatChannelData else { break }
        for frame in 0..<frames {
          let l = Double(samples[0][frame])
          let r = Double(samples[1][frame])
          lowLeft += high * (l - lowLeft)
          lowRight += high * (r - lowRight)
          bandLeft += low * (l - lowLeft - bandLeft)
          bandRight += low * (r - lowRight - bandRight)
          left += bandLeft * bandLeft
          right += bandRight * bandRight
        }
        remaining -= frames
      }
      let ratio = (right + 1e-6) / (left + 1e-6)
      if probe == 0 {
        if ratio >= 1.7 { selected = 1 }
        else if ratio <= 1 / 1.7 { selected = 0 }
        else { return nil }
      }
      if (selected == 1 && ratio >= 1.32) || (selected == 0 && ratio <= 1 / 1.32) {
        agreements += 1
      }
    }
    return agreements >= 3 ? selected : nil
  }

  private static func finishSide(
    _ stream: ChordPCMStream, analyzer: UnsafeMutableRawPointer, session: ChordAnalysisSession
  ) throws -> [String: Any] {
    try stream.finish()
    try session.check()
    return try analysisJSON(analyzer)
  }

  private static func analysisJSON(_ analyzer: UnsafeMutableRawPointer) throws -> [String: Any] {
    guard let pointer = freetune_chords_finish(analyzer) else { throw error("AudioAnalysisFailed") }
    defer { freetune_fingerprint_free(pointer) }
    guard let json = String(validatingUTF8: pointer), let data = json.data(using: .utf8),
          let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw error("AudioAnalysisFailed")
    }
    return result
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
    if completed.wait(timeout: .now() + 180) != .success { stop(code: "FileReadTimeout") }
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

/** Bandlimited 16 kHz conversion with one sample clock across decoded chunks. */
private final class ChordPCMStream {
  private let rate: Double
  private let push: ([Int16], Int) throws -> Void
  private let radius: Int
  private let taps: Int
  private let kernels: [[Double]]
  private var ring: [Double]
  private var nonzeroSamples = 0
  private var buffer = [Int16](repeating: 0, count: 4096)
  private var count = 0
  private var sourceFrames: Int64 = 0
  private var finished = false
  private(set) var outputFrames: Int64 = 0

  init(rate: Double, push: @escaping ([Int16], Int) throws -> Void) {
    let radius = rate == 16000 ? 0 : Int(ceil(48 * max(1, rate / 16000)))
    self.rate = rate
    self.push = push
    self.radius = radius
    self.taps = 2 * radius
    self.ring = [Double](repeating: 0, count: radius == 0 ? 0 : 2 * radius + 4)
    self.kernels = radius == 0 ? [] : Self.makeKernels(rate: rate, radius: radius)
  }

  private static func makeKernels(rate: Double, radius: Int) -> [[Double]] {
    let taps = 2 * radius
    let cutoff = 0.94 * min(1, 16000 / rate)
    var phases = [[Double]]()
    phases.reserveCapacity(257)
    for phase in 0...256 {
      let fraction = Double(phase) / 256
      var weights = [Double](repeating: 0, count: taps)
      var total = 0.0
      for tap in 0..<taps {
        let distance = Double(tap - radius + 1) - fraction
        var weight = 0.0
        if abs(distance) < Double(radius) {
          let angle = Double.pi * distance / Double(radius)
          let window = 0.42 + 0.5 * cos(angle) + 0.08 * cos(2 * angle)
          let sinc = distance == 0 ? cutoff : sin(Double.pi * cutoff * distance) / (Double.pi * distance)
          weight = sinc * window
        }
        weights[tap] = weight
        total += weight
      }
      for tap in 0..<taps { weights[tap] /= total }
      phases.append(weights)
    }
    return phases
  }

  func append(_ sample: Double) throws {
    guard Double(sourceFrames + 1) <= rate * 900 else { throw NSError(domain: "AudioTooLong", code: 1) }
    guard !finished else { throw NSError(domain: "AudioAnalysisFailed", code: 1) }
    sourceFrames += 1
    if radius == 0 {
      try emit(sample)
      return
    }
    let slot = Int((sourceFrames - 1) % Int64(ring.count))
    if ring[slot] != 0 { nonzeroSamples -= 1 }
    ring[slot] = sample
    if sample != 0 { nonzeroSamples += 1 }
    try drain(ending: false)
  }

  private func drain(ending: Bool) throws {
    let target = Int64(Double(sourceFrames) * 16000 / rate)
    while outputFrames < target {
      // Recompute from the output index; retain noninteger AVAudioFile rates.
      let position = Double(outputFrames) * rate / 16000
      let center = Int64(position)
      if !ending && center + Int64(radius) >= sourceFrames { return }
      // Exact zeros only: every retained sample and every padded edge is zero.
      if nonzeroSamples == 0 {
        try emit(0)
        continue
      }
      let phase = (position - Double(center)) * 256
      let lower = Int(phase)
      let blend = phase - Double(lower)
      let weights = kernels[lower]
      let firstSource = center - Int64(radius) + 1
      // Keep full-kernel normalization; unavailable edge samples are zero.
      let firstTap = Int(min(Int64(taps), max(0, -firstSource)))
      let endTap = Int(max(0, min(Int64(taps), sourceFrames - firstSource)))
      var value = 0.0
      if firstTap < endTap {
        var index = Int((firstSource + Int64(firstTap)) % Int64(ring.count))
        if blend == 0 {
          for tap in firstTap..<endTap {
            value += ring[index] * weights[tap]
            index += 1
            if index == ring.count { index = 0 }
          }
        } else {
          let next = kernels[lower + 1]
          for tap in firstTap..<endTap {
            value += ring[index] * (weights[tap] + (next[tap] - weights[tap]) * blend)
            index += 1
            if index == ring.count { index = 0 }
          }
        }
      }
      try emit(value)
    }
  }

  private func emit(_ sample: Double) throws {
    buffer[count] = Int16(max(-32768, min(32767, sample.rounded())))
    count += 1
    outputFrames += 1
    if count == buffer.count { try push(buffer, count); count = 0 }
  }

  func finish() throws {
    if finished { return }
    finished = true
    if radius != 0 { try drain(ending: true) }
    if count > 0 { try push(buffer, count); count = 0 }
  }
}
