import AVFoundation
import MediaPlayer
import React
import UIKit

/// Selects only device-local, unprotected media. No MusicKit catalog or stream access.
@objc(LocalMusicPicker)
final class LocalMusicPicker: NSObject, RCTBridgeModule, MPMediaPickerControllerDelegate, UIAdaptivePresentationControllerDelegate {
  static func moduleName() -> String! { "LocalMusicPicker" }
  @objc static func requiresMainQueueSetup() -> Bool { true }
  @objc var methodQueue: DispatchQueue! { DispatchQueue.main }

  private final class Request {
    let resolve: RCTPromiseResolveBlock
    let reject: RCTPromiseRejectBlock
    var exporter: AVAssetExportSession?
    var timeout: DispatchWorkItem?
    var output: URL?
    var analysisOutput: URL?
    var needsUploadCopy = true
    var preparing = false
    var owner: String?
    private let lock = NSLock()
    private var stopped = false
    private var reader: AVAssetReader?
    func check() throws {
      lock.lock(); let cancelled = stopped; lock.unlock()
      if cancelled { throw NSError(domain: "Cancelled", code: 1) }
    }
    func attach(_ value: AVAssetReader) throws {
      lock.lock()
      if stopped { lock.unlock(); throw NSError(domain: "Cancelled", code: 1) }
      reader = value
      lock.unlock()
    }
    func stop() {
      lock.lock(); stopped = true; let value = reader; lock.unlock()
      value?.cancelReading()
    }
    init(_ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock) {
      self.resolve = resolve; self.reject = reject
    }
  }
  private var current: Request?
  private weak var picker: MPMediaPickerController?
  private var files: [String: URL] = [:]
  private var originals: [String: URL] = [:]
  private var analysisFiles: [String: URL] = [:]
  private var clips: [String: [URL]] = [:]
  private var invalidated = false
  private let preparations: OperationQueue = {
    let queue = OperationQueue()
    queue.qualityOfService = .userInitiated
    queue.maxConcurrentOperationCount = 1
    return queue
  }()

  @objc func pickSong(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    beginSelection(uploadAudio: true, resolve: resolve, reject: reject)
  }

  @objc func pickSongForAnalysis(_ uploadAudio: Bool, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    beginSelection(uploadAudio: uploadAudio, resolve: resolve, reject: reject)
  }

  @objc func matchSongForAnalysis(_ identity: NSDictionary, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard !invalidated else { reject("AnalysisUnsupported", "Module unavailable", nil); return }
    guard current == nil, preparations.operationCount < 2 else { reject("Busy", "Selection already active", nil); return }
    guard let title = identity["title"] as? String, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          let artist = identity["artist"] as? String, !artist.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      resolve(nil); return
    }
    let album = identity["album"] as? String
    let duration = (identity["duration"] as? NSNumber)?.doubleValue
    let request = Request(resolve, reject)
    request.needsUploadCopy = false
    current = request
    let findMatch = { [weak self, weak request] in
      DispatchQueue.main.async {
        guard let self = self, let request = request, self.current === request else { return }
        guard MPMediaLibrary.authorizationStatus() == .authorized else {
          self.current = nil
          request.resolve(nil)
          return
        }
        let query = MPMediaQuery.songs()
        query.addFilterPredicate(MPMediaPropertyPredicate(value: title, forProperty: MPMediaItemPropertyTitle))
        let eligible = (query.items ?? []).filter { item in
          guard item.artist?.localizedCaseInsensitiveCompare(artist) == .orderedSame,
                !item.isCloudItem, !item.hasProtectedAsset, item.assetURL != nil,
                item.playbackDuration.isFinite, (1...900).contains(item.playbackDuration) else { return false }
          if let duration = duration, duration.isFinite, duration > 0 {
            return abs(item.playbackDuration - duration) <= 7
          }
          return true
        }
        let albumMatches = album.map { name in
          eligible.filter { $0.albumTitle?.localizedCaseInsensitiveCompare(name) == .orderedSame }
        } ?? []
        let matches = albumMatches.isEmpty ? eligible : albumMatches
        guard matches.count == 1, let item = matches.first else {
          self.current = nil
          request.resolve(nil)
          return
        }
        self.prepare(item, for: request)
      }
    }
    if MPMediaLibrary.authorizationStatus() == .notDetermined {
      MPMediaLibrary.requestAuthorization { _ in findMatch() }
    } else { findMatch() }
  }

  private func beginSelection(uploadAudio: Bool, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard !invalidated else { reject("AnalysisUnsupported", "Module unavailable", nil); return }
    guard current == nil, preparations.operationCount < 2 else { reject("Busy", "Selection already active", nil); return }
    let request = Request(resolve, reject)
    request.needsUploadCopy = uploadAudio
    current = request
    let present = { [weak self, weak request] in
      DispatchQueue.main.async {
        guard let self = self, let request = request, self.current === request else { return }
        guard MPMediaLibrary.authorizationStatus() == .authorized else {
          self.fail(request, "MusicPermissionDenied"); return
        }
        guard let presenter = RCTPresentedViewController(), presenter.viewIfLoaded?.window != nil,
              !presenter.isBeingDismissed else {
          self.fail(request, "MusicUnavailable"); return
        }
        let picker = MPMediaPickerController(mediaTypes: .music)
        picker.delegate = self
        picker.allowsPickingMultipleItems = false
        picker.showsCloudItems = false
        picker.showsItemsWithProtectedAssets = false
        if let popover = picker.popoverPresentationController {
          popover.sourceView = presenter.view
          popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
          popover.permittedArrowDirections = []
        }
        self.picker = picker
        presenter.present(picker, animated: true)
        picker.presentationController?.delegate = self
      }
    }
    if MPMediaLibrary.authorizationStatus() == .notDetermined {
      MPMediaLibrary.requestAuthorization { _ in present() }
    } else { present() }
  }

  func mediaPickerDidCancel(_ mediaPicker: MPMediaPickerController) {
    guard picker === mediaPicker else { return }
    picker = nil
    mediaPicker.dismiss(animated: true)
    if let request = current { fail(request, "Cancelled") }
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    guard let picker = picker, presentationController.presentedViewController === picker else { return }
    self.picker = nil
    if let request = current { fail(request, "Cancelled") }
  }

  func mediaPicker(_ mediaPicker: MPMediaPickerController, didPickMediaItems collection: MPMediaItemCollection) {
    guard picker === mediaPicker else { return }
    picker = nil
    mediaPicker.dismiss(animated: true)
    guard let request = current, !request.preparing else { return }
    guard let item = collection.items.first else { fail(request, "Cancelled"); return }
    prepare(item, for: request)
  }

  private func prepare(_ item: MPMediaItem, for request: Request) {
    guard !item.hasProtectedAsset else { fail(request, "ProtectedSong"); return }
    guard !item.isCloudItem, let source = item.assetURL,
          source.isFileURL || source.scheme?.lowercased() == "ipod-library" else {
      fail(request, "MusicSongUnavailable"); return
    }
    guard item.playbackDuration.isFinite, item.playbackDuration >= 1 else { fail(request, "AudioTooShort"); return }
    guard item.playbackDuration <= 900 else { fail(request, "AudioTooLong"); return }
    request.preparing = true
    let title = item.title ?? ""
    let artist = item.artist ?? ""
    let token = UUID().uuidString
    let output = FileManager.default.temporaryDirectory.appendingPathComponent("freetune-chords-\(token).m4a")
    export(request, source: source, output: output) { [weak self] prepared, analysis in
      guard let self = self else { return }
      self.files[token] = prepared
      self.originals[token] = source
      var selection = ["token": token, "uri": prepared.absoluteString, "title": title, "artist": artist]
      if let analysis = analysis {
        self.analysisFiles[token] = analysis
        selection["analysisUri"] = analysis.absoluteString
      }
      request.resolve(selection)
    }
  }

  /// Export a bounded window of a currently owned selection.
  @objc func transcriptionClip(_ token: String, start: NSNumber, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard !invalidated, let prepared = files[token], let source = originals[token], start.doubleValue.isFinite, (0.0...885.0).contains(start.doubleValue) else {
      reject("MusicSongUnavailable", "Selection unavailable", nil); return
    }
    guard current == nil, preparations.operationCount < 2 else { reject("Busy", "Export already active", nil); return }
    let request = Request(resolve, reject)
    request.owner = token
    current = request
    let output = FileManager.default.temporaryDirectory.appendingPathComponent("freetune-lyrics-\(UUID().uuidString).wav")
    request.output = output
    let timeout = DispatchWorkItem { [weak self, weak request] in
      guard let self = self, let request = request else { return }
      self.fail(request, "FileReadTimeout")
    }
    request.timeout = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 60, execute: timeout)
    preparations.addOperation { [weak self, weak request] in
      guard let request = request else { return }
      do {
        // Media-library URLs can export successfully while rejecting direct
        // AVAssetReader access. The existing local copy still has the same timeline.
        do {
          try Self.makeTranscriptionClip(source, output: output, start: start.doubleValue, request: request)
        } catch {
          try request.check()
          guard source != prepared else { throw error }
          try? FileManager.default.removeItem(at: output)
          try Self.makeTranscriptionClip(prepared, output: output, start: start.doubleValue, request: request)
        }
        DispatchQueue.main.async {
          guard let self = self, self.current === request else {
            try? FileManager.default.removeItem(at: output); return
          }
          request.timeout?.cancel()
          self.clips[token, default: []].append(output)
          self.current = nil
          request.resolve(output.absoluteString)
        }
      } catch {
        try? FileManager.default.removeItem(at: output)
        DispatchQueue.main.async {
          guard let self = self else { try? FileManager.default.removeItem(at: output); return }
          self.fail(request, (error as NSError).domain == "Cancelled" ? "Cancelled" : "AudioDecodeFailed")
        }
      }
    }
  }

  /// Decode the original selection once to bounded 16 kHz mono PCM, without
  /// another lossy AAC encoding step or any Music metadata in the upload.
  private static func makeTranscriptionClip(_ source: URL, output: URL, start: Double, request: Request) throws {
    try request.check()
    let asset = AVURLAsset(url: source)
    let tracks = asset.tracks(withMediaType: .audio)
    guard !tracks.isEmpty else { throw NSError(domain: "AudioDecodeFailed", code: 1) }
    let reader = try AVAssetReader(asset: asset)
    try request.attach(reader)
    defer { reader.cancelReading() }
    reader.timeRange = CMTimeRange(start: CMTime(seconds: start, preferredTimescale: 600), duration: CMTime(seconds: 15, preferredTimescale: 600))
    let audio = AVAssetReaderAudioMixOutput(audioTracks: tracks, audioSettings: [
      AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16000,
      AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16,
      AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
      AVLinearPCMIsNonInterleaved: false
    ])
    guard reader.canAdd(audio) else { throw NSError(domain: "AudioDecodeFailed", code: 1) }
    reader.add(audio)
    guard reader.startReading() else { throw NSError(domain: "AudioDecodeFailed", code: 1) }
    var pcm = Data()
    while let sample = audio.copyNextSampleBuffer() {
      try request.check()
      guard let block = CMSampleBufferGetDataBuffer(sample) else { throw NSError(domain: "AudioDecodeFailed", code: 1) }
      let count = min(CMBlockBufferGetDataLength(block), 480000 - pcm.count)
      if count <= 0 { break }
      var bytes = Data(count: count)
      let status = bytes.withUnsafeMutableBytes { storage in
        CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: count, destination: storage.baseAddress!)
      }
      guard status == kCMBlockBufferNoErr else { throw NSError(domain: "AudioDecodeFailed", code: 1) }
      pcm.append(bytes)
    }
    try request.check()
    guard reader.status != .failed, !pcm.isEmpty else { throw NSError(domain: "AudioDecodeFailed", code: 1) }
    var wave = Data("RIFF".utf8)
    func append32(_ value: UInt32) { var little = value.littleEndian; withUnsafeBytes(of: &little) { wave.append(contentsOf: $0) } }
    func append16(_ value: UInt16) { var little = value.littleEndian; withUnsafeBytes(of: &little) { wave.append(contentsOf: $0) } }
    append32(UInt32(36 + pcm.count)); wave.append(Data("WAVEfmt ".utf8)); append32(16)
    append16(1); append16(1); append32(16000); append32(32000); append16(2); append16(16)
    wave.append(Data("data".utf8)); append32(UInt32(pcm.count)); wave.append(pcm)
    try request.check()
    try wave.write(to: output, options: .atomic)
    try request.check()
  }

  // AVAssetReader may return PCM that still includes decoder priming or
  // end padding. Only trim what this decoded buffer explicitly declares.
  private static func trimFrames(_ sample: CMSampleBuffer, _ key: CFString,
                                 rate: Double, limit: Int) throws -> Int {
    guard let value = CMGetAttachment(sample, key: key, attachmentModeOut: nil) else { return 0 }
    guard CFGetTypeID(value) == CFDictionaryGetTypeID() else {
      throw NSError(domain: "AudioDecodeFailed", code: 1)
    }
    let time = CMTimeMakeFromDictionary(value as! CFDictionary)
    let count = (time.seconds * rate).rounded()
    guard count.isFinite, count >= 0, count <= Double(limit) else {
      throw NSError(domain: "AudioDecodeFailed", code: 1)
    }
    return Int(count)
  }

  // Keep stereo and the original sample rate for chord analysis. The compact
  // AAC copy is still available for the existing opt-in lyrics upload.
  private static func prepareAnalysisAudio(_ source: URL, output: URL, request: Request) throws {
    try request.check()
    let asset = AVURLAsset(url: source)
    guard let track = asset.tracks(withMediaType: .audio).first else {
      throw NSError(domain: "AudioDecodeFailed", code: 1)
    }
    let reader = try AVAssetReader(asset: asset)
    try request.attach(reader)
    defer { reader.cancelReading() }
    let audio = AVAssetReaderTrackOutput(track: track, outputSettings: [
      AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 32,
      AVLinearPCMIsFloatKey: true, AVLinearPCMIsBigEndianKey: false,
      AVLinearPCMIsNonInterleaved: false
    ])
    audio.alwaysCopiesSampleData = false
    guard reader.canAdd(audio) else { throw NSError(domain: "AudioDecodeFailed", code: 1) }
    reader.add(audio)
    guard reader.startReading() else { throw NSError(domain: "AudioDecodeFailed", code: 1) }
    var file: AVAudioFile?
    var writtenFrames: AVAudioFramePosition = 0
    let sourceFormat = (track.formatDescriptions as? [CMFormatDescription])?.first
    var inspectPrefix = sourceFormat.map { CMFormatDescriptionGetMediaSubType($0) == kAudioFormatMPEGLayer3 } ?? false
    var prefix = [Float]()
    while let sample = audio.copyNextSampleBuffer() {
      try request.check()
      guard let description = CMSampleBufferGetFormatDescription(sample),
            let stream = CMAudioFormatDescriptionGetStreamBasicDescription(description),
            stream.pointee.mFormatID == kAudioFormatLinearPCM,
            stream.pointee.mBitsPerChannel == 32,
            let format = AVAudioFormat(streamDescription: stream),
            format.commonFormat == .pcmFormatFloat32, format.isInterleaved,
            let block = CMSampleBufferGetDataBuffer(sample) else {
        throw NSError(domain: "UnsupportedPcmFormat", code: 1)
      }
      let decoded = CMSampleBufferGetNumSamples(sample)
      let leading = try trimFrames(sample, kCMSampleBufferAttachmentKey_TrimDurationAtStart,
                                   rate: format.sampleRate, limit: decoded)
      let trailing = try trimFrames(sample, kCMSampleBufferAttachmentKey_TrimDurationAtEnd,
                                    rate: format.sampleRate, limit: decoded - leading)
      if leading > 0 || format.sampleRate < 32000 || format.channelCount > 2 {
        inspectPrefix = false
      }
      let frames = decoded - leading - trailing
      guard frames > 0 else { continue }
      if file == nil {
        file = try AVAudioFile(forWriting: output, settings: format.settings,
                               commonFormat: .pcmFormatFloat32, interleaved: true)
      }
      guard let file = file, file.processingFormat.channelCount == format.channelCount,
            file.processingFormat.sampleRate == format.sampleRate,
            let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(frames)) else {
        throw NSError(domain: "UnsupportedPcmFormat", code: 1)
      }
      writtenFrames += AVAudioFramePosition(frames)
      guard Double(writtenFrames) <= format.sampleRate * 900 else {
        throw NSError(domain: "AudioTooLong", code: 1)
      }
      buffer.frameLength = AVAudioFrameCount(frames)
      let storage = buffer.mutableAudioBufferList.pointee.mBuffers
      let stride = Int(stream.pointee.mBytesPerFrame)
      let count = frames * stride
      guard stride == Int(format.channelCount) * MemoryLayout<Float>.size,
            decoded * stride == CMBlockBufferGetDataLength(block), count <= Int(storage.mDataByteSize),
            let destination = storage.mData,
            CMBlockBufferCopyDataBytes(block, atOffset: leading * stride, dataLength: count, destination: destination) == kCMBlockBufferNoErr else {
        throw NSError(domain: "AudioDecodeFailed", code: 1)
      }
      // Some readers split the first MPEG frame across several PCM buffers.
      // Inspect only a single frame, before any window of either model runs.
      if inspectPrefix || !prefix.isEmpty {
        let channels = Int(format.channelCount)
        let samples = destination.assumingMemoryBound(to: Float.self)
        let take = min(frames, 1152 - prefix.count / channels)
        prefix.append(contentsOf: UnsafeBufferPointer(start: samples, count: take * channels))
        if prefix.count < 1152 * channels { continue }
        let skip = inspectPrefix ? prefix.withUnsafeBufferPointer {
          stems_mp3_preroll($0.baseAddress!, channels)
        } : 0
        inspectPrefix = false
        guard let head = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 1152),
              let data = head.mutableAudioBufferList.pointee.mBuffers.mData else {
          throw NSError(domain: "UnsupportedPcmFormat", code: 1)
        }
        head.frameLength = AVAudioFrameCount(1152 - skip)
        prefix.withUnsafeBytes {
          data.copyMemory(from: $0.baseAddress!.advanced(by: skip * stride), byteCount: (1152 - skip) * stride)
        }
        try file.write(from: head)
        prefix.removeAll()
        writtenFrames -= AVAudioFramePosition(skip)
        if frames == take { continue }
        memmove(destination, destination.advanced(by: take * stride), (frames - take) * stride)
        buffer.frameLength = AVAudioFrameCount(frames - take)
      }
      try file.write(from: buffer)
    }
    try request.check()
    guard reader.status == .completed, writtenFrames > 0, prefix.isEmpty else {
      throw NSError(domain: "AudioDecodeFailed", code: 1)
    }
  }

  private func export(_ request: Request, source: URL, output: URL, onSuccess: @escaping (URL, URL?) -> Void) {
    request.output = output
    let analysis = output.deletingPathExtension().appendingPathExtension("caf")
    request.analysisOutput = analysis
    let timeout = DispatchWorkItem { [weak self, weak request] in
      guard let self = self, let request = request else { return }
      self.fail(request, "FileReadTimeout")
    }
    request.timeout = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 60, execute: timeout)
    // Metadata loading and export preparation must not stall the picker/main thread.
    preparations.addOperation { [weak self, weak request] in
      guard let request = request else { return }
      var prepared: URL?
      do {
        try Self.prepareAnalysisAudio(source, output: analysis, request: request)
        prepared = analysis
      } catch {
        try? FileManager.default.removeItem(at: analysis)
      }
      let needsAAC = request.needsUploadCopy || prepared == nil
      let exporter = needsAAC
        ? AVAssetExportSession(asset: AVURLAsset(url: source), presetName: AVAssetExportPresetAppleM4A)
        : nil
      DispatchQueue.main.async { [prepared] in
        guard let self = self, self.current === request else {
          try? FileManager.default.removeItem(at: analysis); return
        }
        if !needsAAC, let prepared = prepared {
          request.timeout?.cancel()
          self.current = nil
          onSuccess(prepared, nil)
          return
        }
        guard let exporter = exporter else { self.fail(request, "UnsupportedAudio"); return }
        request.exporter = exporter
        exporter.outputURL = output
        exporter.outputFileType = .m4a
        exporter.metadata = []
        exporter.exportAsynchronously { [weak self, weak request] in
          DispatchQueue.main.async {
            guard let self = self, let request = request, self.current === request else {
              try? FileManager.default.removeItem(at: output); return
            }
            guard exporter.status == .completed else { self.fail(request, "AudioDecodeFailed"); return }
            request.timeout?.cancel()
            self.current = nil
            onSuccess(output, prepared)
          }
        }
      }
    }
  }

  private func fail(_ request: Request, _ code: String) {
    guard current === request else { return }
    current = nil
    request.timeout?.cancel()
    request.stop()
    request.exporter?.cancelExport()
    if let output = request.output { try? FileManager.default.removeItem(at: output) }
    if let output = request.analysisOutput { try? FileManager.default.removeItem(at: output) }
    request.reject(code, code, nil)
  }

  @objc func cancelSelection() {
    if let request = current {
      let presentedPicker = picker
      picker = nil
      presentedPicker?.dismiss(animated: true)
      fail(request, "Cancelled")
    }
  }

  @objc func releaseSong(_ token: String) {
    // Tokens only: callers cannot supply a path to delete or touch the Music library.
    if let request = current, request.owner == token { fail(request, "Cancelled") }
    originals.removeValue(forKey: token)
    if let output = analysisFiles.removeValue(forKey: token) { try? FileManager.default.removeItem(at: output) }
    for clip in clips.removeValue(forKey: token) ?? [] { try? FileManager.default.removeItem(at: clip) }
    if let output = files.removeValue(forKey: token) { try? FileManager.default.removeItem(at: output) }
  }

  @objc func invalidate() {
    DispatchQueue.main.async {
      self.invalidated = true
      self.preparations.cancelAllOperations()
      self.cancelSelection()
      for token in Array(self.files.keys) { self.releaseSong(token) }
    }
  }
}
