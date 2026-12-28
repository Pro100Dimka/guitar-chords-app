import AudioToolbox
import AVFoundation
import CoreHaptics
import Foundation
import React
import UIKit

@objc(PerformanceAudio)
class PerformanceAudio: RCTEventEmitter, AVAudioPlayerDelegate {
    private var recorder: StreamingTake?
    private var player: AVAudioPlayer?
    private var cue: AVAudioPlayer?
    private var preparedStrings: [String: AVAudioPlayer] = [:]
    private var preparedStringOrder: [String] = []
    private var preparedAlternates: [String: AVAudioPlayer] = [:]
    private var preparedSizes: [String: Int] = [:]
    private var pendingFingerings: [String: [RCTPromiseResolveBlock]] = [:]
    private var guitarStrings: [Int: AVAudioPlayer] = [:]
    private var guitarFadeGeneration: UInt64 = 0
    // These voices and deadlines belong to the serial audio control queue.
    private var scoreSession = 0.0
    private var guitarFades: [ObjectIdentifier: (generation: UInt64, slot: Int?)] = [:]
    private var guitarKeyLimit = 32
    private var reportedScoreDelay: Double?
    private var canceledScoreThrough = 0.0
    private var scoreAnchor: (time: DispatchTime, elapsedMs: Double, started: Bool)?
    private var scoreSerial: UInt64 = 0
    private var scoreGates: [Int: (session: Double, atMs: Double, token: UInt64, handedOff: Bool)] = [:]
    private struct ScoreAttack {
        let atMs: Double
        let key: String
        let primary: AVAudioPlayer
        let alternate: AVAudioPlayer?
        let end: DispatchTime
    }
    private struct ScoreEvent {
        let time: DispatchTime
        let token: UInt64
        let index: Int
        let attack: ScoreAttack?
    }
    private var scoreEvents: [ScoreEvent] = []
    private var scoreTimer: DispatchSourceTimer?
    private var scoreDeadline: DispatchTime?
    private var guitarClickTimer: DispatchSourceTimer?
    private var guitarClickGeneration: UInt64 = 0
    private var guitarClickVoice: AVAudioPlayer?
    private var pendingBeatImpact: (work: DispatchWorkItem, fromClock: Bool)?
    private var pendingStringImpact: DispatchWorkItem?
    private var drumGroove: AVAudioPlayer?
    private var drumGrooveGeneration: UInt64 = 0
    private var drumGrooveGain: Float = 0
    private var stringSessionActive = false
    private var bassImpact: UIImpactFeedbackGenerator?
    private var trebleImpact: UIImpactFeedbackGenerator?
    private var guitarHapticEngine: CHHapticEngine?
    private var guitarHapticReady = false
    private var lastGuitarImpact: TimeInterval = -.infinity
    private var lastGuitarHapticPlayback: TimeInterval = -.infinity

    @objc func prepareGuitarHaptics() {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            if self.bassImpact == nil { self.bassImpact = UIImpactFeedbackGenerator(style: .heavy) }
            if self.trebleImpact == nil { self.trebleImpact = UIImpactFeedbackGenerator(style: .medium) }
            self.bassImpact?.prepare()
            self.trebleImpact?.prepare()
            self.prepareGuitarHapticEngine()
        }
    }

    // Engine state and players are owned by the main queue.
    private func prepareGuitarHapticEngine() {
        guard guitarHapticEngine == nil, CHHapticEngine.capabilitiesForHardware().supportsHaptics,
              let engine = try? CHHapticEngine() else { return }
        guitarHapticEngine = engine
        engine.playsHapticsOnly = true
        engine.isAutoShutdownEnabled = true
        let clearEngine = { [weak self, weak engine] in
            DispatchQueue.main.async {
                guard let self, let engine, self.guitarHapticEngine === engine else { return }
                self.guitarHapticReady = false
                self.guitarHapticEngine = nil
            }
        }
        engine.stoppedHandler = { _ in clearEngine() }
        engine.resetHandler = clearEngine
        engine.start { [weak self, weak engine] error in
            DispatchQueue.main.async {
                guard let self, let engine, self.guitarHapticEngine === engine else { return }
                guard error == nil else {
                    clearEngine()
                    return
                }
                self.guitarHapticReady = true
            }
        }
    }

    private func guitarImpact(_ index: Int, intensity: Float, fromClock: Bool = false) {
        let beat = index == 6
        let attack = ProcessInfo.processInfo.systemUptime
        // Manual strings share a rate limit. Each main metronome beat has its own deadline.
        if !beat {
            guard attack - lastGuitarImpact >= 0.12 else { return }
            lastGuitarImpact = attack
        }
        let work = DispatchWorkItem { [weak self] in
            let now = ProcessInfo.processInfo.systemUptime
            guard let self, UIApplication.shared.applicationState == .active, now - attack < 0.04 else { return }
            if !beat && now - self.lastGuitarHapticPlayback < 0.12 { return }
            self.lastGuitarHapticPlayback = now
            self.playGuitarImpact(beat ? 0 : index, intensity: intensity)
        }
        if beat {
            pendingBeatImpact?.work.cancel()
            pendingBeatImpact = (work, fromClock)
        } else {
            pendingStringImpact?.cancel()
            pendingStringImpact = work
        }
        DispatchQueue.main.async(execute: work)
    }

    // Called only on main, which owns the generators and the haptic engine.
    private func playGuitarImpact(_ index: Int, intensity: Float) {
        let bass = index < 3
        if guitarHapticReady, let engine = guitarHapticEngine {
            do {
                let treble = Float(index) / 5
                let peak = min(1, intensity * 1.5)
                let duration = 0.040 + 0.024 * Double(intensity) - 0.008 * Double(treble)
                let parameters = [
                    CHHapticEventParameter(parameterID: .hapticIntensity, value: peak),
                    CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.55 + 0.4 * treble)
                ]
                let event = CHHapticEvent(eventType: .hapticContinuous, parameters: parameters,
                                          relativeTime: 0, duration: duration)
                let pattern = try CHHapticPattern(events: [event], parameters: [])
                let player = try engine.makePlayer(with: pattern)
                try player.start(atTime: CHHapticTimeImmediate)
                return
            } catch {
                guitarHapticReady = false
                guitarHapticEngine = nil
            }
        }
        let generator = bass ? bassImpact : trebleImpact
        generator?.impactOccurred(intensity: CGFloat(intensity))
        generator?.prepare()
        prepareGuitarHapticEngine()
    }
    private var metronomeEngine: AVAudioEngine?
    private var metronomeNode: AVAudioPlayerNode?
    private var beatEngine: AVAudioEngine?
    private var beatNodes: [AVAudioPlayerNode] = []
    private var beatBuffers: [AVAudioPCMBuffer] = []
    private var lastTake: URL?
    private var processing = Set<String>()
    private let control = DispatchQueue(label: "audio.control", qos: .userInteractive)
    private let worker = DispatchQueue(label: "guitar.prepare", qos: .userInitiated)
    private let drumWorker = DispatchQueue(label: "drums.prepare", qos: .userInitiated)
    private let filesWorker = DispatchQueue(label: "recording.files", qos: .utility)
    private let recordingFilesLock = NSLock()
    private var activeRecordingFiles = Set<String>()
    private var observers: [NSObjectProtocol] = []
    private var observing = false
    private var instrumentInterrupted = false
    private var applicationActive = false
    private var invalidated = false
    private var canPlayInstrument: Bool { !invalidated && !instrumentInterrupted && applicationActive }
    private var directory: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("performances", isDirectory: true)
    }
    override init() {
        super.init()
        applicationActive = UIApplication.shared.applicationState == .active
        filesWorker.async { [weak self] in try? self?.reconcileRecordings() }
        observers.append(NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.control.async { [weak self] in
                guard let self else { return }
                self.applicationActive = false
                for index in Array(self.scoreGates.keys) { self.stopGuitarString(index) }
                self.discardScoreSchedule()
            }
        })
        observers.append(NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.control.async { [weak self] in
                self?.applicationActive = false
                self?.finishTake()
                self?.stopPlayback()
                self?.emit("playbackInterrupted")
            }
        })
        observers.append(NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.control.async { [weak self] in
                self?.applicationActive = true
                self?.handleForeground()
            }
        })
        observers.append(NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] notification in
            self?.control.async { [weak self] in self?.handleInterruption(notification) }
        })
        observers.append(NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.control.async { [weak self] in self?.reportScoreDelay() }
        })
    }
    private func handleForeground() {
        guard applicationActive else { return }
        // An interruption need not deliver .ended. Permit the next explicit
        // Play to reactivate the session, without starting audio on foreground.
        instrumentInterrupted = false
    }
    private func handleInterruption(_ notification: Notification) {
        guard let value = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: value) else { return }
        if type == .began {
            // Suspension notifications can arrive after didBecomeActive.
            // They describe an inactive session, not an ongoing interruption.
            let suspended = notification.userInfo?[AVAudioSessionInterruptionWasSuspendedKey] as? Bool == true
            instrumentInterrupted = !(suspended && applicationActive)
            finishTake()
            stopPlayback()
            emit("playbackInterrupted")
        } else if type == .ended {
            // The JS transport requires an explicit new Play; this only permits it.
            instrumentInterrupted = false
        }
    }
    deinit { recorder?.finish(interrupted: true) { _ in }; clearMetronomeBeats(); observers.forEach(NotificationCenter.default.removeObserver) }
    @objc override static func requiresMainQueueSetup() -> Bool { true }
    @objc override func constantsToExport() -> [AnyHashable: Any] {
        ["hasMetronomeVoice": true, "hasMultiTrackScore": true, "hasExtendedScoreQueue": true,
         "hasScorePresentationTime": true, "hasInstrumentFLAC": true]
    }
    override var methodQueue: DispatchQueue! { control }
    override func supportedEvents() -> [String]! { ["onPerformanceAudio", "onScorePresentation"] }
    override func startObserving() { observing = true }
    override func stopObserving() { observing = false }
    override func invalidate() {
        invalidated = true
        observing = false
        instrumentInterrupted = true
        finishTake()
        stopPlayback()
        super.invalidate()
    }
    private func emit(_ state: String, uri: String? = nil) {
        guard !invalidated else { return }
        if state == "playbackInterrupted" && !observing { return }
        sendEvent(withName: "onPerformanceAudio", body: ["state": state, "uri": uri ?? ""])
    }
    @objc func startTake(_ songId: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        guard canPlayInstrument else { reject("RECORDING_FAILED", "Audio unavailable", nil); return }
        guard songId.range(of: "^[1-9][0-9]*$", options: .regularExpression) != nil, recorder == nil, processing.isEmpty else {
            reject("RECORDING_BUSY", "Recording unavailable", nil); return
        }
        guard AVAudioSession.sharedInstance().recordPermission == .granted else {
            reject("RECORDING_FAILED", "Microphone permission denied", nil); return
        }
        stopPlayback()
        var ownedURL: URL?
        var capture: StreamingTake?
        var activationRequested = false
        do {
            let url = try reserveActiveRecordingURL(songId)
            ownedURL = url
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker, .allowBluetooth])
            activationRequested = true
            try session.setActive(true)
            guard session.isInputAvailable else { throw NSError(domain: "PerformanceAudio", code: 1) }
            let recording = try StreamingTake(url: url)
            capture = recording
            recording.onStop = { [weak self, weak recording] in
                self?.control.async { [weak self, weak recording] in
                    guard let self = self, let recording = recording, self.recorder === recording else { return }
                    self.finishTake()
                }
            }
            recorder = recording
            try recording.start()
            lastTake = nil
            resolve(url.path)
        } catch {
            recorder = nil
            capture?.cancelStartup()
            if let url = ownedURL { releaseRecordingURL(url); try? removeRecordingFiles(url) }
            if activationRequested {
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            }
            reject("RECORDING_FAILED", "Could not start recording", error)
        }
    }
    @discardableResult private func finishTake() -> String? {
        guard let capture = recorder else { return lastTake?.path }
        recorder = nil
        let url = capture.url
        lastTake = capture.currentTime >= 0.2 ? url : nil
        processing.insert(url.path)
        emit("processing", uri: url.path)
        capture.finish(interrupted: instrumentInterrupted || !applicationActive) { [weak self] result in
            self?.control.async { [weak self] in
                guard let self = self else { return }
                self.releaseRecordingURL(url)
                self.processing.remove(url.path)
                switch result {
                case .success(let interrupted):
                    self.emit(interrupted ? "interrupted" : "saved", uri: url.path)
                case .failure:
                    if self.lastTake == url { self.lastTake = nil }
                    self.emit("error", uri: url.path)
                }
            }
        }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        return lastTake?.path
    }
    @objc func stopTake(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) { resolve(finishTake()) }
    private func withRecordingFilesLock<T>(_ body: () throws -> T) rethrows -> T {
        recordingFilesLock.lock()
        defer { recordingFilesLock.unlock() }
        return try body()
    }
    private func reserveActiveRecordingURL(_ songId: String) throws -> URL {
        try withRecordingFilesLock {
            let url = try reserveRecordingURL(songId)
            activeRecordingFiles.insert(url.resolvingSymlinksInPath().path)
            return url
        }
    }
    private func releaseRecordingURL(_ url: URL) {
        _ = withRecordingFilesLock { activeRecordingFiles.remove(url.resolvingSymlinksInPath().path) }
    }
    private func reserveRecordingURL(_ songId: String, timestamp: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) throws -> URL {
        let files = FileManager.default
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        var candidate = timestamp
        while true {
            let url = directory.appendingPathComponent("song-\(songId)-\(candidate).m4a")
            let base = url.deletingPathExtension()
            let blocked = processing.contains(url.path) || recorder?.url == url ||
                files.fileExists(atPath: base.appendingPathExtension("processing.m4a").path) ||
                files.fileExists(atPath: base.appendingPathExtension("interrupted").path)
            if !blocked {
                do {
                    try Data().write(to: url, options: .withoutOverwriting)
                    return url
                } catch let error as CocoaError where error.code == .fileWriteFileExists { }
            }
            guard candidate < Int64.max else { throw CocoaError(.fileWriteFileExists) }
            candidate += 1
        }
    }
    private func localFile(_ path: String) throws -> URL {
        let url = URL(fileURLWithPath: path).resolvingSymlinksInPath()
        guard url.deletingLastPathComponent() == directory.resolvingSymlinksInPath(), url.lastPathComponent.range(of: "^song-[0-9]+-[0-9]+\\.(m4a|wav)$", options: .regularExpression) != nil else {
            throw NSError(domain: "PerformanceAudio", code: 2)
        }
        return url
    }
    private func reconcileRecordings() throws {
        let files = FileManager.default
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        let entries = try files.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.fileSizeKey])
        for partial in entries {
            guard partial.lastPathComponent.range(of: "^song-[0-9]+-[0-9]+\\.processing\\.m4a$", options: .regularExpression) != nil else { continue }
            let name = partial.lastPathComponent.replacingOccurrences(of: ".processing.m4a", with: ".m4a")
            let target = directory.appendingPathComponent(name)
            let path = target.resolvingSymlinksInPath().path
            let recover = try withRecordingFilesLock { () throws -> Bool in
                guard !activeRecordingFiles.contains(path) else { return false }
                if files.fileExists(atPath: target.path), (try URL(fileURLWithPath: target.path).resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0) > 0 {
                    try files.removeItem(at: partial)
                    return false
                }
                return true
            }
            guard recover else { continue }
            // Opening an orphan AAC can block. Keep it off main and outside
            // the short lock that protects new reservations and finalization.
            let valid: Bool
            do {
                let audio = try AVAudioFile(forReading: partial)
                valid = audio.length > 0
            } catch {
                // A locked device or temporary I/O failure can hide a valid take.
                // Only discard a rejected container from our own AAC writer.
                let failure = error as NSError
                // AVAudioFile can report AudioFile status codes in its own domain.
                guard failure.domain == NSOSStatusErrorDomain || failure.domain == "com.apple.coreaudio.avfaudio",
                      failure.code == Int(kAudioFileInvalidFileError) ||
                      failure.code == Int(kAudioFileUnsupportedFileTypeError) else { continue }
                valid = false
            }
            try withRecordingFilesLock {
                guard !activeRecordingFiles.contains(path), files.fileExists(atPath: partial.path) else { return }
                if files.fileExists(atPath: target.path), (try URL(fileURLWithPath: target.path).resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0) > 0 {
                    try files.removeItem(at: partial)
                } else if valid {
                    if files.fileExists(atPath: target.path) { try files.removeItem(at: target) }
                    try files.moveItem(at: partial, to: target)
                    let marker = target.deletingPathExtension().appendingPathExtension("interrupted")
                    if !files.fileExists(atPath: marker.path) { try Data().write(to: marker, options: .withoutOverwriting) }
                } else { try files.removeItem(at: partial) }
            }
        }
        for url in entries {
            guard url.lastPathComponent.range(of: "^song-[0-9]+-[0-9]+\\.(m4a|wav)$", options: .regularExpression) != nil else { continue }
            try withRecordingFilesLock {
                guard !activeRecordingFiles.contains(url.resolvingSymlinksInPath().path), files.fileExists(atPath: url.path) else { return }
                // Directory URLs can cache pre-recovery metadata. Read a fresh
                // URL after a completed partial has replaced its empty target.
                let current = URL(fileURLWithPath: url.path)
                if (try current.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0) == 0 {
                    try files.removeItem(at: current)
                }
            }
        }
        for marker in entries {
            guard marker.lastPathComponent.range(of: "^song-[0-9]+-[0-9]+\\.interrupted$", options: .regularExpression) != nil else { continue }
            let target = marker.deletingPathExtension().appendingPathExtension("m4a")
            let partial = marker.deletingPathExtension().appendingPathExtension("processing.m4a")
            try withRecordingFilesLock {
                if !activeRecordingFiles.contains(target.resolvingSymlinksInPath().path), !files.fileExists(atPath: target.path), !files.fileExists(atPath: partial.path), files.fileExists(atPath: marker.path) {
                    try files.removeItem(at: marker)
                }
            }
        }
    }
    private func removeRecordingFiles(_ url: URL) throws {
        recordingFilesLock.lock()
        defer { recordingFilesLock.unlock() }
        let path = url.resolvingSymlinksInPath().path
        guard !activeRecordingFiles.contains(path), !processing.contains(where: { URL(fileURLWithPath: $0).resolvingSymlinksInPath().path == path }),
              recorder?.url.resolvingSymlinksInPath().path != path else {
            throw NSError(domain: "PerformanceAudio", code: 2)
        }
        let partial = url.deletingPathExtension().appendingPathExtension("processing.m4a")
        let marker = url.deletingPathExtension().appendingPathExtension("interrupted")
        // Virtual guitar WAVs have an independent timestamp namespace.
        let owned = url.pathExtension == "m4a" ? [partial, url, marker] : [url]
        for file in owned where FileManager.default.fileExists(atPath: file.path) {
            try FileManager.default.removeItem(at: file)
        }
    }
    @objc func listTakes(_ songId: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        filesWorker.async {
            do {
                try self.reconcileRecordings()
                let files = try FileManager.default.contentsOfDirectory(at: self.directory, includingPropertiesForKeys: [.contentModificationDateKey, .fileSizeKey])
                let rows: [[String: Any]] = try files.filter { $0.lastPathComponent.hasPrefix("song-\(songId)-") && $0.lastPathComponent.range(of: "^song-[0-9]+-[0-9]+\\.(m4a|wav)$", options: .regularExpression) != nil }.compactMap { url -> [String: Any]? in
                    do {
                        let values = try url.resourceValues(forKeys: [.contentModificationDateKey, .fileSizeKey])
                        let interrupted = url.pathExtension == "m4a" && FileManager.default.fileExists(atPath: url.deletingPathExtension().appendingPathExtension("interrupted").path)
                        return ["path": url.path, "date": (values.contentModificationDate ?? .distantPast).timeIntervalSince1970 * 1000, "bytes": values.fileSize ?? 0, "interrupted": interrupted]
                    } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
                        // A deletion may finish after the directory snapshot.
                        return nil
                    }
                }.sorted { ($0["date"] as? Double ?? 0) > ($1["date"] as? Double ?? 0) }
                self.control.async {
                    resolve(rows.filter { $0["path"] as? String != self.recorder?.url.path }.map { row in
                        var current = row
                        current["processing"] = self.processing.contains(row["path"] as? String ?? "")
                        return current
                    })
                }
            } catch {
                self.control.async { reject("FILES_FAILED", "Could not load recordings", error) }
            }
        }
    }
    @objc func playTake(_ path: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        guard canPlayInstrument else { reject("PLAYBACK_FAILED", "Audio unavailable", nil); return }
        guard recorder == nil, !processing.contains(path) else { reject("RECORDING_BUSY", "Recording in progress", nil); return }
        stopPlayback()
        do {
            let playback = try AVAudioPlayer(contentsOf: localFile(path))
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default)
            try session.setActive(true)
            player = playback
            playback.delegate = self
            guard playback.prepareToPlay(), playback.play() else { throw NSError(domain: "PerformanceAudio", code: 3) }
            resolve(playback.duration * 1000)
        } catch { stopPlayback(); reject("PLAYBACK_FAILED", "Could not play recording", error) }
    }
    @objc func stopPlayback() {
        stopGuitarClick()
        pendingStringImpact?.cancel()
        pendingStringImpact = nil
        discardScoreSchedule()
        scoreGates.removeAll()
        stopDrumGroove()
        let wasPlaying = player != nil
        player?.stop(); player = nil
        cue?.stop(); cue = nil
        guitarStrings.values.forEach { $0.stop() }; guitarStrings.removeAll()
        stringSessionActive = false
        metronomeNode?.stop(); metronomeEngine?.stop()
        metronomeNode = nil; metronomeEngine = nil
        clearMetronomeBeats()
        if wasPlaying && recorder == nil { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        if wasPlaying { emit("stopped") }
    }
    @objc func deleteTake(_ path: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        guard recorder == nil, !processing.contains(path) else { reject("RECORDING_BUSY", "Recording in progress", nil); return }
        do { stopPlayback(); try removeRecordingFiles(localFile(path)); resolve(true) }
        catch { reject("DELETE_FAILED", "Could not delete recording", error) }
    }
    @objc func playSuccess() {
        guard canPlayInstrument, recorder == nil, player == nil, let url = Bundle.main.url(forResource: "tuner_success", withExtension: "m4a") else { return }
        cue?.stop()
        cue = try? AVAudioPlayer(contentsOf: url)
        cue?.volume = 0.3
        cue?.play()
    }
    // Keep the exact prepared click sounds and dynamics used by the Play screen.
    // Absolute monotonic deadlines prevent cumulative drift during manual strokes.
    @objc func startGuitarClick(_ keys: [String], gains: [NSNumber], beatMs: Double, division: Int, beats: Int,
                                accent: Bool, pulse: Double, delayMs: Double, vibration: Bool,
                                resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        // JS has already dispatched the direct downbeat on voice 6.
        resetGuitarClick(keepDirectBeat: true)
        guard canPlayInstrument, recorder == nil, player == nil,
              keys.count == 3, keys.allSatisfy({ $0.hasPrefix("metronome:wood:") }),
              gains.count == 3, gains.allSatisfy({ (0...1).contains($0.doubleValue) }),
              (100...4000).contains(beatMs), (1...4).contains(division), (1...32).contains(beats),
              (0...9e15).contains(pulse), pulse == pulse.rounded(), (0...beatMs).contains(delayMs) else { resolve(false); return }
        let voices = keys.compactMap { preparedStrings[$0] }
        guard voices.count == 3 else { resolve(false); return }
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: control)
        guitarClickTimer = timer
        let generation = guitarClickGeneration
        let first = DispatchTime.now() + delayMs / 1000
        let interval = UInt64((beatMs * 1_000_000 / Double(division)).rounded())
        let cycle = beats * division
        let phase = Int(pulse) % cycle
        var last: UInt64?
        timer.setEventHandler { [weak self] in
            guard let self, self.guitarClickGeneration == generation,
                  let activeTimer = self.guitarClickTimer else { return }
            guard self.canPlayInstrument, self.recorder == nil, self.player == nil else {
                self.stopGuitarClick(); return
            }
            let now = DispatchTime.now().uptimeNanoseconds
            let origin = first.uptimeNanoseconds
            guard now >= origin else {
                activeTimer.schedule(deadline: first, leeway: .microseconds(200))
                return
            }
            let elapsed = now - origin
            let slot = elapsed / interval
            if last != slot, elapsed % interval <= min(100_000_000, interval / 2) {
                let at = (phase + Int(slot % UInt64(cycle))) % cycle
                let main = at % division == 0
                let kind = main ? (accent && at == 0 ? 2 : 1) : 0
                let gain = gains[kind].floatValue
                if gain > 0 {
                    self.attackGuitarString(keys[kind], index: 6, volume: gain, intensity: 0, pinned: voices[kind])
                    self.guitarClickVoice = self.guitarStrings[6]
                }
                if main && vibration { self.guitarImpact(6, intensity: kind == 2 ? 0.82 : 0.48, fromClock: true) }
            }
            last = slot
            activeTimer.schedule(deadline: first + Double((slot + 1) * interval) / 1e9, leeway: .microseconds(200))
        }
        timer.schedule(deadline: first, leeway: .microseconds(200))
        timer.resume()
        resolve(true)
    }
    @objc func stopGuitarClick() {
        resetGuitarClick(keepDirectBeat: false)
    }
    private func resetGuitarClick(keepDirectBeat: Bool) {
        if !keepDirectBeat || pendingBeatImpact?.fromClock == true {
            pendingBeatImpact?.work.cancel()
            pendingBeatImpact = nil
        }
        guitarClickGeneration &+= 1
        guitarClickTimer?.cancel()
        guitarClickTimer = nil
        if let voice = guitarClickVoice, guitarStrings[6] === voice { stopGuitarString(6) }
        guitarClickVoice = nil
    }
    @objc func startDrumGroove(_ wave: String, volume: Double) {
        startDrumGrooveAt(wave, volume: volume, offset: 0)
    }
    @objc func startDrumGrooveAt(_ wave: String, volume: Double, offset: Double) {
        guard canPlayInstrument, recorder == nil, volume.isFinite, offset.isFinite, offset >= 0 else {
            stopDrumGroove()
            return
        }
        // Invalidate stale decodes, but keep the current rhythm audible until
        // the replacement has been prepared and accepted by AVAudioPlayer.
        drumGrooveGeneration &+= 1
        let generation = drumGrooveGeneration
        let startedAt = ProcessInfo.processInfo.systemUptime
        drumGrooveGain = Float(min(1, max(0, volume)))
        drumWorker.async { [weak self] in
            guard wave.utf8.count <= 8000000, let data = Data(base64Encoded: wave),
                  let audio = try? AVAudioPlayer(data: data) else { return }
            self?.control.async { [weak self] in
                guard let self, self.drumGrooveGeneration == generation,
                      self.canPlayInstrument, self.recorder == nil else { return }
                self.playDrumGroove(audio, startedAt: startedAt, offset: offset)
            }
        }
    }
    private func activateInstrumentSession() throws {
        let session = AVAudioSession.sharedInstance()
        if session.category != .playAndRecord {
            try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            // Request a short hardware quantum before activation. Some routes
            // enforce a longer one; a rejected preference must not mute play.
            try? session.setPreferredIOBufferDuration(0.005)
        }
        try session.setActive(true)
    }

    private func playDrumGroove(_ audio: AVAudioPlayer, startedAt: TimeInterval, offset: TimeInterval) {
        do {
            if !stringSessionActive {
                try activateInstrumentSession()
                stringSessionActive = true
            }
            audio.numberOfLoops = -1
            audio.volume = drumGrooveGain
            guard audio.prepareToPlay() else { return }
            let elapsed = ProcessInfo.processInfo.systemUptime - startedAt
            // Preserve the clock phase if preparing the loop missed its downbeat.
            if (offset > 0 || elapsed > 0.025), audio.duration > 0 {
                let phase = offset + (elapsed > 0.025 ? elapsed : 0)
                audio.currentTime = phase.truncatingRemainder(dividingBy: audio.duration)
            }
            guard audio.play() else { return }
            drumGroove?.stop()
            drumGroove = audio
        } catch { return }
    }
    @objc func updateDrumGroove(_ volume: Double, haptics: Double) {
        guard volume.isFinite, haptics.isFinite else { return }
        drumGrooveGain = Float(min(1, max(0, volume)))
        drumGroove?.volume = drumGrooveGain
        if drumGroove != nil, haptics > 0 { guitarImpact(6, intensity: Float(min(1, haptics))) }
    }
    @objc func stopDrumGroove() {
        drumGrooveGeneration &+= 1
        drumGroove?.stop()
        drumGroove = nil
    }
    @objc func setMetronome(_ tempo: Double, enabled: Bool, phase: Double) {
        setMetronomePattern(tempo, enabled: enabled, phase: phase, beats: 4)
    }
    @objc func setMetronomePattern(_ tempo: Double, enabled: Bool, phase: Double, beats: Double) {
        metronomeNode?.stop(); metronomeEngine?.stop()
        metronomeNode = nil; metronomeEngine = nil
        guard enabled, canPlayInstrument, recorder == nil, tempo.isFinite, (40...200).contains(tempo), beats.isFinite else { return }
        let count = Int(min(32, max(1, beats)))
        let rate = 22050.0
        let beatFrames = Int((rate * 60 / tempo).rounded())
        let frames = AVAudioFrameCount(beatFrames * count)
        let normalizedPhase = phase.isFinite ? (phase.truncatingRemainder(dividingBy: Double(count)) + Double(count)).truncatingRemainder(dividingBy: Double(count)) : 0
        let shift = Int((Double(beatFrames) * normalizedPhase).rounded()) % Int(frames)
        guard let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
              let samples = buffer.floatChannelData?[0] else { return }
        buffer.frameLength = frames
        for index in 0..<Int(frames) {
            let position = (index + shift) % Int(frames)
            let beat = position / beatFrames
            let time = Double(position % beatFrames) / rate
            let frequency = beat == 0 ? 1800.0 : 900.0
            let level = beat == 0 ? 0.24 : 0.12
            samples[index] = time < 0.03 ? Float(level * sin(2 * .pi * frequency * time) * (1 - exp(-3000 * time)) * exp(-180 * time) * (1 - time / 0.03)) : 0
        }
        let engine = AVAudioEngine()
        let node = AVAudioPlayerNode()
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: format)
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            try session.setActive(true)
            engine.prepare()
            try engine.start()
            node.scheduleBuffer(buffer, at: nil, options: .loops, completionHandler: nil)
            node.play()
            metronomeEngine = engine; metronomeNode = node
            stringSessionActive = true
        } catch { engine.stop() }
    }
    private func prepareMetronomeBeats() -> Bool {
        if beatEngine != nil { return true }
        let rate = 22050.0
        let frames = AVAudioFrameCount(rate * 0.03)
        guard let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1) else { return false }
        let engine = AVAudioEngine()
        var nodes: [AVAudioPlayerNode] = []
        var buffers: [AVAudioPCMBuffer] = []
        for accent in 0...2 {
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
                  let samples = buffer.floatChannelData?[0] else { return false }
            buffer.frameLength = frames
            let frequency = accent == 2 ? 1800.0 : accent == 1 ? 1350.0 : 900.0
            let level = accent == 2 ? 0.24 : accent == 1 ? 0.18 : 0.12
            for index in 0..<Int(frames) {
                let time = Double(index) / rate
                samples[index] = Float(level * sin(2 * .pi * frequency * time) *
                    (1 - exp(-3000 * time)) * exp(-180 * time) *
                    (1 - Double(index) / Double(frames - 1)))
            }
            let node = AVAudioPlayerNode()
            engine.attach(node)
            engine.connect(node, to: engine.mainMixerNode, format: format)
            nodes.append(node); buffers.append(buffer)
        }
        engine.prepare()
        beatEngine = engine; beatNodes = nodes; beatBuffers = buffers
        return true
    }
    // The tab transport owns timing. No looping buffer or independent beat timer.
    @objc func playMetronomeBeat(_ accent: Double, volume: Double) {
        guard canPlayInstrument, recorder == nil, accent.isFinite, volume.isFinite, volume > 0,
              prepareMetronomeBeats(), let engine = beatEngine else { return }
        let kind = Int(min(2, max(0, accent)).rounded())
        do {
            if !engine.isRunning {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
                try session.setActive(true)
                try engine.start()
                stringSessionActive = true
            }
            let node = beatNodes[kind]
            node.stop()
            node.volume = Float(min(1, max(0, volume)))
            node.scheduleBuffer(beatBuffers[kind], at: nil, options: [], completionHandler: nil)
            node.play()
        } catch { clearMetronomeBeats() }
    }
    @objc func stopMetronomeBeats() {
        if pendingBeatImpact?.fromClock == false {
            pendingBeatImpact?.work.cancel()
            pendingBeatImpact = nil
        }
        beatNodes.forEach { $0.stop() }
        beatEngine?.pause()
    }
    private func clearMetronomeBeats() {
        stopMetronomeBeats()
        beatEngine?.stop(); beatEngine = nil
        beatNodes.removeAll(); beatBuffers.removeAll()
    }
    private func cacheGuitar(_ key: String, player: AVAudioPlayer, alternate: AVAudioPlayer? = nil, bytes: Int) {
        preparedStrings[key] = player
        preparedAlternates[key] = alternate
        preparedSizes[key] = bytes
        preparedStringOrder.removeAll { $0 == key }; preparedStringOrder.append(key)
        trimGuitarCache()
    }
    @objc func setScoreSampleCount(_ count: Int) {
        // Reserve only the current chord plus four live keys, within the PCM budget.
        guitarKeyLimit = min(128, max(28, count)) + 4
        trimGuitarCache()
    }
    private func trimGuitarCache() {
        while preparedStringOrder.count > guitarKeyLimit || preparedSizes.values.reduce(0, +) > 32 * 1024 * 1024 {
            let oldest = preparedStringOrder.removeFirst()
            preparedStrings.removeValue(forKey: oldest)
            preparedAlternates.removeValue(forKey: oldest)
            preparedSizes.removeValue(forKey: oldest)
        }
    }
    @objc func prepareGuitar(_ key: String, wave: String) {
        guard key.count <= 256, wave.utf8.count <= 8000000 else { return }
        if let player = preparedStrings[key] {
            cacheGuitar(key, player: player, alternate: preparedAlternates[key], bytes: preparedSizes[key] ?? 0)
            return
        }
        guard let data = Data(base64Encoded: wave), let audio = try? AVAudioPlayer(data: data), audio.prepareToPlay() else { return }
        cacheGuitar(key, player: audio, bytes: data.count)
    }
    @objc func prepareFingering(_ key: String, wave: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard key.count <= 256, wave.utf8.count <= 8000000 else { resolve(false); return }
        if let player = preparedStrings[key], let alternate = preparedAlternates[key] {
            cacheGuitar(key, player: player, alternate: alternate, bytes: preparedSizes[key] ?? 0)
            resolve(true); return
        }
        guard !wave.isEmpty else { resolve(false); return }
        if pendingFingerings[key] != nil {
            pendingFingerings[key]?.append(resolve)
            return
        }
        pendingFingerings[key] = [resolve]
        worker.async { [weak self] in
            let prepared: (AVAudioPlayer, AVAudioPlayer, Int)? = {
                let data: Data?
                let drum = wave.hasPrefix("drum-flac:")
                if drum || wave.hasPrefix("bass-flac:") {
                    let parts = wave.split(separator: ":", maxSplits: 3, omittingEmptySubsequences: false)
                    guard parts.count == 4, let rate = Int32(parts[1]),
                          let gain = Double(parts[2]) else { return nil }
                    data = FTInstrumentWave(String(parts[3]), rate, gain, drum)
                } else {
                    data = Data(base64Encoded: wave)
                }
                guard let data,
                      let first = try? AVAudioPlayer(data: data), let second = try? AVAudioPlayer(data: data),
                      first.prepareToPlay(), second.prepareToPlay() else { return nil }
                return (first, second, data.count * 2)
            }()
            guard let self else { resolve(false); return }
            self.control.async {
                let waiters = self.pendingFingerings.removeValue(forKey: key) ?? []
                if let (first, second, bytes) = prepared {
                    self.cacheGuitar(key, player: first, alternate: second, bytes: bytes)
                }
                let ready = self.preparedAlternates[key] != nil
                waiters.forEach { $0(ready) }
            }
        }
    }
    @objc func playPreparedGuitar(_ key: String) {
        guard canPlayInstrument, recorder == nil, let audio = preparedStrings[key] else { return }
        let previous = cue
        cue = nil
        if previous === audio { previous?.pause() }
        else { fadeGuitar(previous, duration: 0.016, cleanupAfter: 0.02) }
        stopPlayback()
        do {
            let session = AVAudioSession.sharedInstance()
            if session.category != .playAndRecord {
                try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            }
            try session.setActive(true)
            stringSessionActive = true
            audio.currentTime = 0
            audio.setVolume(1, fadeDuration: 0)
            guard audio.play() else { return }
            cue = audio
            if let alternate = preparedAlternates[key] {
                preparedStrings[key] = alternate; preparedAlternates[key] = audio
            }
            preparedStringOrder.removeAll { $0 == key }; preparedStringOrder.append(key)
        } catch { cue = nil }
    }
    @objc func stopGuitarString(_ index: Int) {
        let scheduled = scoreGates.removeValue(forKey: index) != nil
        fadeGuitar(guitarStrings.removeValue(forKey: index), duration: 0.016, cleanupAfter: 0.02,
                   slot: index, resetScoreVoice: scheduled)
    }
    private func fadeGuitar(_ voice: AVAudioPlayer?, duration: TimeInterval, cleanupAfter: TimeInterval,
                            slot: Int? = nil, resetScoreVoice: Bool = false) {
        guard let voice else { return }
        let id = ObjectIdentifier(voice)
        guitarFadeGeneration &+= 1
        let generation = guitarFadeGeneration
        guitarFades[id] = (generation, slot)
        voice.setVolume(0, fadeDuration: duration)
        control.asyncAfter(deadline: .now() + cleanupAfter) { [weak self] in
            // A player can be reused and retired again before its old cleanup.
            guard let self, self.guitarFades[id]?.generation == generation else { return }
            self.guitarFades.removeValue(forKey: id)
            guard self.cue !== voice,
                  !self.guitarStrings.values.contains(where: { $0 === voice }) else { return }
            // Resuming a paused score voice can outlast its next gate even
            // after rewinding. Reset only the retired player, after its fade.
            if resetScoreVoice { voice.stop() } else { voice.pause() }
            voice.currentTime = 0
            if resetScoreVoice { _ = voice.prepareToPlay() }
        }
    }
    private func discardScoreSchedule() {
        scoreAnchor = nil
        scoreTimer?.cancel()
        scoreTimer = nil
        scoreDeadline = nil
        scoreEvents.removeAll()
    }
    @objc func cancelScoreNotes(_ session: Double, keepAtMs: [NSNumber]) {
        guard (1...9e15).contains(session), session.rounded() == session else { return }
        canceledScoreThrough = max(canceledScoreThrough, session)
        guard session == scoreSession else { return }
        discardScoreSchedule()
        // Only the exact attack retained by the JS transport acquires its new
        // musical release. The native and JS clocks can straddle a string change.
        for (index, owner) in scoreGates where owner.session == session && !owner.handedOff {
            if keepAtMs.indices.contains(index), keepAtMs[index].doubleValue == owner.atMs {
                scoreGates[index]?.handedOff = true
            } else {
                stopGuitarString(index)
            }
        }
    }
    @objc func releaseScoreString(_ session: Double, string: Int, atMs: Double) {
        guard let owner = scoreGates[string], owner.handedOff, owner.session == session, owner.atMs == atMs else { return }
        stopGuitarString(string)
    }
    @objc func scheduleScoreNotes(_ session: Double, elapsedMs: Double, notes: [[String: Any]]) {
        let batchLimit = 256
        // Like Android, allow two transport windows to overlap. JS can retire
        // notes before the native timer drains their attacks and releases.
        let eventLimit = 2 * batchLimit * 2
        guard (1...9e15).contains(session), session.rounded() == session, session >= scoreSession,
              (0...9e10).contains(elapsedMs), notes.count <= batchLimit else { return }
        guard canPlayInstrument, recorder == nil, player == nil else {
            cancelScoreNotes(session, keepAtMs: [])
            return
        }
        let received = DispatchTime.now()
        if session > scoreSession {
            guard session > canceledScoreThrough else { return }
            if scoreAnchor != nil { cancelScoreNotes(scoreSession, keepAtMs: []) }
            scoreSession = session
            reportedScoreDelay = nil
            scoreAnchor = (received, elapsedMs, false)
        }
        // A canceled session cannot be reopened by an older bridge call.
        guard let anchor = scoreAnchor else { return }
        let positionMs = anchor.elapsedMs + Double(received.uptimeNanoseconds - anchor.time.uptimeNanoseconds) / 1_000_000
        for note in notes {
            guard scoreEvents.count + 2 <= eventLimit, let key = note["key"] as? String, key.utf8.count <= 256,
                  let index = note["string"] as? Int, index >= 0, index != 6,
                  let at = note["atMs"] as? Double, let end = note["endMs"] as? Double,
                  at.isFinite, at >= 0, end.isFinite, end > at, end - at <= 60000,
                  at - positionMs <= 4100, end > positionMs,
                  let primary = preparedStrings[key] else { continue }
            // Keep the accepted sample alive even if preload evicts its key before the attack.
            scoreSerial &+= 1
            let token = scoreSerial
            let release = received + (end - positionMs) / 1000
            let attack = ScoreAttack(atMs: at, key: key, primary: primary, alternate: preparedAlternates[key], end: release)
            let due = received + max(0, at - positionMs) / 1000
            scoreEvents.append(ScoreEvent(time: due, token: token, index: index, attack: attack))
            scoreEvents.append(ScoreEvent(time: release, token: token, index: index, attack: nil))
        }
        scoreEvents.sort { $0.time == $1.time ? $0.token > $1.token : $0.time > $1.time }
        drainScoreEvents()
    }
    private func reportScoreDelay() {
        // A route can change during a held note or a rest between batches.
        guard scoreAnchor?.started == true else { return }
        guard observing else {
            reportedScoreDelay = nil
            return
        }
        let delayMs = AVAudioSession.sharedInstance().outputLatency * 1000
        guard delayMs.isFinite, delayMs > 0 else {
            reportedScoreDelay = nil
            return
        }
        guard delayMs != reportedScoreDelay else { return }
        reportedScoreDelay = delayMs
        sendEvent(withName: "onScorePresentation", body: ["session": scoreSession, "delayMs": delayMs])
    }
    private func drainScoreEvents() {
        while let event = scoreEvents.last, event.time <= DispatchTime.now() {
            scoreEvents.removeLast()
            if let attack = event.attack {
                guard DispatchTime.now() < attack.end else { continue }
                attackGuitarString(attack.key, index: event.index, volume: 0.22, intensity: 0,
                                  scheduled: attack, token: event.token)
            } else if scoreGates[event.index]?.token == event.token {
                stopGuitarString(event.index)
            }
        }
        guard let deadline = scoreEvents.last?.time else {
            scoreTimer?.cancel()
            scoreTimer = nil
            scoreDeadline = nil
            return
        }
        guard deadline != scoreDeadline else { return }
        scoreDeadline = deadline
        // One native timer drives the entire batch. Limit wakeup coalescing to a
        // fraction of a short note, including when JS submits it 120 ms ahead.
        if let timer = scoreTimer {
            timer.schedule(deadline: deadline, leeway: .microseconds(200))
        } else {
            let timer = DispatchSource.makeTimerSource(flags: .strict, queue: control)
            timer.setEventHandler { [weak self] in
                self?.scoreDeadline = nil
                self?.drainScoreEvents()
            }
            scoreTimer = timer
            timer.schedule(deadline: deadline, leeway: .microseconds(200))
            timer.resume()
        }
    }
    @objc func playGuitarString(_ key: String, index: Int) {
        attackGuitarString(key, index: index, volume: 0.22, intensity: 0)
    }
    @objc func pluckGuitarString(_ key: String, index: Int) {
        attackGuitarString(key, index: index, volume: 0.22, intensity: 1)
    }
    @objc func playDynamicGuitarString(_ key: String, index: Int, volume: Double, haptics: Double) {
        guard volume.isFinite, haptics.isFinite else { return }
        attackGuitarString(key, index: index, volume: Float(max(0, min(1, volume))),
                           intensity: Float(max(0, min(1, haptics))))
    }
    private func attackGuitarString(_ key: String, index: Int, volume: Float, intensity: Float,
                                   scheduled: ScoreAttack? = nil, token: UInt64? = nil, pinned: AVAudioPlayer? = nil) {
        let metronomeVoice = index == 6 && key.hasPrefix("metronome:wood:")
        guard canPlayInstrument, recorder == nil, index >= 0, index != 6 || metronomeVoice,
              let primary = preparedStrings[key] ?? scheduled?.primary ?? pinned else { return }
        let alternate = preparedAlternates[key] ?? scheduled?.alternate
        func available(_ candidate: AVAudioPlayer) -> Bool {
            // A released player still carries the tail of its track. Only
            // recycle the older tail of a rapid run on the same string.
            if scheduled != nil, let alternate, let fade = guitarFades[ObjectIdentifier(candidate)], candidate.isPlaying {
                let other = candidate === primary ? alternate : primary
                guard fade.slot == index, let newer = guitarFades[ObjectIdentifier(other)],
                      newer.slot == index, newer.generation > fade.generation else { return false }
            }
            if cue === candidate {
                if candidate.isPlaying { return false }
                cue = nil
            }
            if let owner = guitarStrings.first(where: { $0.key != index && $0.value === candidate }) {
                if candidate.isPlaying { return false }
                guitarStrings.removeValue(forKey: owner.key)
                scoreGates.removeValue(forKey: owner.key)
            }
            return true
        }
        let audio: AVAudioPlayer
        // Evicted events pin the same pair without the cache's rotation.
        // A release removes the string owner before its fade has finished.
        if preparedStrings[key] == nil, let alternate,
           guitarStrings[index] === primary ||
            (guitarStrings[index] !== alternate &&
             (guitarFades[ObjectIdentifier(primary)]?.generation ?? 0) > (guitarFades[ObjectIdentifier(alternate)]?.generation ?? 0)),
           available(alternate) { audio = alternate }
        else if available(primary) { audio = primary }
        else if let alternate, available(alternate) { audio = alternate }
        else if let data = primary.data, let extra = try? AVAudioPlayer(data: data) {
            // Both prepared players belong to other sounding strings or a cue.
            // This overlapping voice shares their WAV and lives for its own gate.
            audio = extra
        } else { return }
        if !stringSessionActive {
            do {
                try activateInstrumentSession()
                stringSessionActive = true
            } catch { return }
        }
        // Session activation and voice allocation can outlast a short note.
        if let scheduled, DispatchTime.now() >= scheduled.end { return }
        let previous = guitarStrings[index]
        if previous === audio {
            audio.pause()
            guitarStrings.removeValue(forKey: index)
            scoreGates.removeValue(forKey: index)
        }
        // Begin on the transport's attack, before even a very short note's gate
        // can release it. Only the old voice's fade cleanup is deferred.
        if audio.isPlaying || audio.currentTime != 0 { audio.currentTime = 0 }
        audio.setVolume(volume, fadeDuration: 0)
        var started = audio.play()
        if !started {
            do {
                try activateInstrumentSession()
                if let scheduled, DispatchTime.now() >= scheduled.end { return }
                started = audio.play()
            } catch { started = false }
            stringSessionActive = started
        }
        // Keep a distinct predecessor and its release until playback succeeds.
        guard started else { return }
        guitarFades.removeValue(forKey: ObjectIdentifier(audio))
        if previous !== audio {
            fadeGuitar(previous, duration: 0.008, cleanupAfter: 0.01, slot: index,
                       resetScoreVoice: scoreGates[index] != nil)
        }
        guitarStrings[index] = audio
        scoreGates.removeValue(forKey: index)
        if let scheduled, let token {
            scoreGates[index] = (scoreSession, scheduled.atMs, token, false)
            scoreAnchor?.started = true
            if reportedScoreDelay == nil { reportScoreDelay() }
        }
        // Alternate on every attack so a repeated pluck can start at once while
        // its predecessor finishes its release. Paused players stay prepared.
        if preparedStrings[key] === primary, audio === primary, let alternate {
            preparedStrings[key] = alternate; preparedAlternates[key] = audio
        }
        if intensity > 0 { guitarImpact(index, intensity: intensity) }
    }
    @objc func playGuitar(_ wave: String) {
        let key = "inline-preview"
        guard wave.utf8.count <= 8000000 else { return }
        preparedStrings.removeValue(forKey: key)
        preparedAlternates.removeValue(forKey: key)
        preparedSizes.removeValue(forKey: key)
        preparedStringOrder.removeAll { $0 == key }
        prepareGuitar(key, wave: wave)
        playPreparedGuitar(key)
    }
    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        control.async { [weak self] in
            if player === self?.player { self?.stopPlayback() }
        }
    }
    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        control.async { [weak self] in
            if player === self?.player { self?.stopPlayback(); self?.emit("error") }
        }
    }

}

private final class StreamingTake {
    let url: URL
    var onStop: (() -> Void)?
    private let engine: AVAudioEngine
    private let queue = DispatchQueue(label: "recording.stream", qos: .userInitiated)
    private let lock = NSLock()
    private let rate: Double
    private let output: URL
    private let marker: URL
    private var writer: AVAudioFile?
    private var effect: RecordingPolish
    private var frames: Int64 = 0
    private var written: Int64 = 0
    private var pending = 0
    private var pendingFrames: Int64 = 0
    private var lastBuffer = ProcessInfo.processInfo.systemUptime
    private var watchdog: DispatchSourceTimer?
    private var stopped = false
    private var finishing = false
    private var issue: Error?
    private var writeIssue: Error?
    private var tapInstalled = false

    var currentTime: Double {
        lock.lock(); defer { lock.unlock() }
        return Double(frames) / rate
    }

    init(url: URL) throws {
        let inputEngine = AVAudioEngine()
        engine = inputEngine
        self.url = url
        output = url.deletingPathExtension().appendingPathExtension("processing.m4a")
        marker = url.deletingPathExtension().appendingPathExtension("interrupted")
        let format = inputEngine.inputNode.outputFormat(forBus: 0)
        guard format.sampleRate.isFinite, (8000...192000).contains(format.sampleRate),
              (1...32).contains(format.channelCount), format.commonFormat == .pcmFormatFloat32,
              !format.isInterleaved else { throw NSError(domain: "RecordingFormat", code: 1) }
        rate = format.sampleRate
        effect = RecordingPolish(rate: format.sampleRate)
        try Data().write(to: marker, options: .withoutOverwriting)
        writer = try AVAudioFile(forWriting: output, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: rate,
            AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 160000
        ], commonFormat: .pcmFormatFloat32, interleaved: false)
    }

    func start() throws {
        let format = engine.inputNode.outputFormat(forBus: 0)
        engine.inputNode.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in
            self?.append(buffer)
        }
        tapInstalled = true
        engine.prepare()
        try engine.start()
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler { [weak self] in
            guard let self = self else { return }
            self.lock.lock()
            let stalled = !self.stopped && self.issue == nil && ProcessInfo.processInfo.systemUptime - self.lastBuffer > 3
            if stalled { self.issue = NSError(domain: "RecordingInputUnavailable", code: 1) }
            self.lock.unlock()
            if stalled { self.onStop?() }
        }
        watchdog = timer
        timer.resume()
    }

    private func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        guard !stopped, issue == nil else { lock.unlock(); return }
        guard frames < Int64(rate * 1800) else {
            stopped = true; lock.unlock()
            DispatchQueue.main.async { [weak self] in self?.onStop?() }; return
        }
        guard pending < 8, pendingFrames + Int64(buffer.frameLength) <= Int64(rate),
              buffer.frameLength > 0, buffer.frameLength <= 65536,
              buffer.format.sampleRate == rate,
              let source = buffer.floatChannelData,
              let copy = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength),
              let destination = copy.floatChannelData else {
            issue = NSError(domain: "RecordingBacklog", code: 1)
            lock.unlock()
            DispatchQueue.main.async { [weak self] in self?.onStop?() }; return
        }
        copy.frameLength = buffer.frameLength
        for channel in 0..<Int(buffer.format.channelCount) {
            destination[channel].update(from: source[channel], count: Int(buffer.frameLength))
        }
        pending += 1
        pendingFrames += Int64(buffer.frameLength)
        frames += Int64(buffer.frameLength)
        lastBuffer = ProcessInfo.processInfo.systemUptime
        queue.async { [self] in
            do {
                if writeIssue == nil { try render(copy) }
            } catch {
                writeIssue = error
                lock.lock(); issue = error; lock.unlock()
                DispatchQueue.main.async { [weak self] in self?.onStop?() }
            }
            lock.lock(); pending -= 1; pendingFrames -= Int64(copy.frameLength); lock.unlock()
        }
        lock.unlock()
    }

    private func render(_ input: AVAudioPCMBuffer) throws {
        guard let writer = writer, let samples = input.floatChannelData,
              let stereo = AVAudioPCMBuffer(pcmFormat: writer.processingFormat, frameCapacity: input.frameLength),
              let output = stereo.floatChannelData else { throw NSError(domain: "RecordingWrite", code: 1) }
        stereo.frameLength = input.frameLength
        let channels = Int(input.format.channelCount)
        for frame in 0..<Int(input.frameLength) {
            var sample = 0.0
            for channel in 0..<channels { sample += Double(samples[channel][frame]) }
            let value = effect.processStereo(sample / Double(channels))
            output[0][frame] = Float(value.0); output[1][frame] = Float(value.1)
        }
        try writer.write(from: stereo)
        written += Int64(input.frameLength)
    }

    private func stopInput() {
        watchdog?.cancel(); watchdog = nil
        if tapInstalled { engine.inputNode.removeTap(onBus: 0); tapInstalled = false }
        engine.stop()
    }

    func cancelStartup() {
        lock.lock(); stopped = true; lock.unlock()
        stopInput()
        queue.sync { writer = nil }
    }

    func finish(interrupted: Bool, completion: @escaping (Result<Bool, Error>) -> Void) {
        lock.lock()
        if finishing { lock.unlock(); return }
        finishing = true; stopped = true
        lock.unlock()
        stopInput()
        queue.async { [self] in
            lock.lock(); var partial = interrupted || issue != nil; lock.unlock()
            if !partial {
                do { try appendTail() } catch { partial = true; writeIssue = error }
            }
            writer = nil
            let result: Result<Bool, Error>
            do {
                guard written >= Int64(rate * 0.2),
                      let file = try? AVAudioFile(forReading: output), file.length > 0 else {
                    throw writeIssue ?? NSError(domain: "RecordingEmpty", code: 1)
                }
                _ = try FileManager.default.replaceItemAt(url, withItemAt: output)
                if !partial {
                    do { try FileManager.default.removeItem(at: marker) } catch { partial = true }
                }
                result = .success(partial)
            } catch {
                if written < Int64(rate * 0.2) {
                    try? FileManager.default.removeItem(at: output)
                    try? FileManager.default.removeItem(at: marker)
                }
                if (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) == 0 {
                    try? FileManager.default.removeItem(at: url)
                }
                result = .failure(error)
            }
            DispatchQueue.main.async { completion(result) }
        }
    }

    private func appendTail() throws {
        guard let writer = writer,
              let buffer = AVAudioPCMBuffer(pcmFormat: writer.processingFormat, frameCapacity: 4096),
              let samples = buffer.floatChannelData else { throw NSError(domain: "RecordingTail", code: 1) }
        var remaining = Int(rate)
        while remaining > 0 {
            buffer.frameLength = AVAudioFrameCount(min(remaining, 4096))
            for frame in 0..<Int(buffer.frameLength) {
                let value = effect.processStereo(0)
                let fade = min(1, Double(remaining - frame - 1) / (rate * 0.08))
                samples[0][frame] = Float(value.0 * fade); samples[1][frame] = Float(value.1 * fade)
            }
            try writer.write(from: buffer)
            remaining -= Int(buffer.frameLength)
        }
    }
}

private struct RecordingPolish {
    let equalizers: [[Double]]
    var eqState = [[Double]](repeating: [0, 0], count: 2)
    let roomDamping: Double
    let highPass: Double
    let envelopeRate: Double
    let attack: Double
    let release: Double
    var delays: [[Double]]
    var diffusion: [[Double]]
    var diffusionPositions = [Int](repeating: 0, count: 2)
    var positions = [Int](repeating: 0, count: 6)
    var damping = [Double](repeating: 0, count: 6)
    var previous = 0.0, filtered = 0.0, power = 0.0, gain = 1.0, limiter = 1.0
    init(rate: Double) {
        equalizers = [(380.0, -1.5), (3200.0, -1.0)].map { frequency, db in
            let a = pow(10.0, db / 40)
            let w = 2 * Double.pi * frequency / rate
            let alpha = sin(w) / 1.6
            let divisor = 1 + alpha / a
            return [(1 + alpha * a) / divisor, -2 * cos(w) / divisor,
                    (1 - alpha * a) / divisor, -2 * cos(w) / divisor, (1 - alpha / a) / divisor]
        }
        roomDamping = exp(-2 * .pi * 2400 / rate)
        highPass = exp(-2 * .pi * 75 / rate)
        envelopeRate = exp(-1 / (0.025 * rate))
        attack = exp(-1 / (0.015 * rate))
        release = exp(-1 / (0.25 * rate))
        diffusion = [0.005, 0.0017].map { [Double](repeating: 0, count: Int($0 * rate)) }
        delays = [0.0437, 0.0573, 0.0719, 0.0893, 0.1091, 0.1317].map { [Double](repeating: 0, count: Int($0 * rate)) }
    }
    mutating func process(_ input: Double) -> Double {
        let stereo = processStereo(input)
        return (stereo.0 + stereo.1) * 0.5
    }
    mutating func processStereo(_ input: Double) -> (Double, Double) {
        let sample = input.isFinite ? input : 0
        filtered = highPass * (filtered + sample - previous)
        previous = sample
        var tone = filtered
        for i in equalizers.indices {
            let c = equalizers[i]
            let output = c[0] * tone + eqState[i][0]
            eqState[i][0] = c[1] * tone - c[3] * output + eqState[i][1]
            eqState[i][1] = c[2] * tone - c[4] * output
            tone = output
        }
        power = envelopeRate * power + (1 - envelopeRate) * tone * tone
        let level = sqrt(power)
        let compression = level > 0.15 ? sqrt(0.15 / level) : 1
        let quiet = 0.85 + 0.15 * min(1, max(0, level / 0.002))
        let target = 1.05 * compression * quiet
        let smoothing = target < gain ? attack : release
        gain = smoothing * gain + (1 - smoothing) * target
        let dry = tone * gain
        var diffuse = dry
        for i in diffusion.indices {
            let delayed = diffusion[i][diffusionPositions[i]]
            let output = delayed - 0.55 * diffuse
            diffusion[i][diffusionPositions[i]] = diffuse + 0.55 * output
            diffusionPositions[i] += 1
            if diffusionPositions[i] == diffusion[i].count { diffusionPositions[i] = 0 }
            diffuse = output
        }
        var roomLeft = 0.0, roomRight = 0.0
        for i in delays.indices {
            let delayed = delays[i][positions[i]]
            damping[i] = roomDamping * damping[i] + (1 - roomDamping) * delayed
            delays[i][positions[i]] = diffuse + 0.48 * damping[i]
            positions[i] += 1
            if positions[i] == delays[i].count { positions[i] = 0 }
            if i % 2 == 0 { roomLeft += delayed } else { roomRight += delayed }
        }
        let roomGain = 0.65 / Double(delays.count / 2)
        let left = dry + roomGain * roomLeft, right = dry + roomGain * roomRight
        let ceiling = min(1, 0.88 / max(max(abs(left), abs(right)), 1e-12))
        limiter = ceiling < limiter ? ceiling : release * limiter + (1 - release) * ceiling
        return (min(0.88, max(-0.88, left * limiter)), min(0.88, max(-0.88, right * limiter)))
    }
}
