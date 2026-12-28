"""Exercise production Swift string ownership with deterministic audio doubles.

No device audio or playback-latency claim is made. A full iOS build separately
checks the real AVFoundation signatures; this probe checks command ordering.
"""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def method(source, name, prefix="@objc"):
    start = source.index(f"    {prefix} func {name}(")
    opening = source.index("{", start)
    depth = 1
    end = opening + 1
    while depth:
        depth += (source[end] == "{") - (source[end] == "}")
        end += 1
    return source[start:end].replace(f"{prefix} ", "", 1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path)
    args = parser.parse_args()
    compiler = shutil.which("swiftc")
    if not compiler:
        raise SystemExit("Requires Swift compiler. No native performance checks ran.")
    root = Path(__file__).resolve().parent
    if sys.platform == "darwin" and not args.source:
        with tempfile.TemporaryDirectory() as folder:
            probe = Path(folder) / "instrument-mixer"
            subprocess.run([
                "xcrun", "clang", "-O2", "-fobjc-arc", "-framework", "Foundation",
                "-framework", "AudioToolbox", "-Iios", "scripts/test-instrument-mixer.m",
                "ios/InstrumentWave.m", "-o", str(probe)
            ], cwd=root, check=True)
            subprocess.run([str(probe)], cwd=root, check=True)
    source = (args.source or root / "ios/PerformanceAudio.swift").read_text(encoding="utf-8")
    production = "\n".join(method(source, name) for name in ["playGuitarString", "pluckGuitarString", "playDynamicGuitarString", "stopGuitarString", "stopPlayback", "startDrumGroove", "updateDrumGroove", "stopDrumGroove", "stopMetronomeBeats", "prepareFingering", "playPreparedGuitar", "scheduleScoreNotes", "cancelScoreNotes", "releaseScoreString", "startGuitarClick", "stopGuitarClick"])
    production += "\n" + method(source, "activateInstrumentSession", "private")
    production += "\n" + method(source, "emit", "private")
    if "override func invalidate()" in source:
        production += "\n" + next(line for line in source.splitlines() if "private var invalidated =" in line)
        production += "\n    override " + method(source, "invalidate", "override").strip()
    production += "\n" + method(source, "startTake") + "\n" + method(source, "playTake")
    production += "\n" + method(source, "playDrumGroove", "private")
    production += "\n" + method(source, "startDrumGrooveAt")
    production += "\n" + method(source, "attackGuitarString", "private")
    production += "\n" + method(source, "guitarImpact", "private")
    production += "\n" + method(source, "resetGuitarClick", "private")
    production += "\n" + method(source, "drainScoreEvents", "private")
    production += "\n" + method(source, "reportScoreDelay", "private")
    production += "\n" + method(source, "discardScoreSchedule", "private")
    score_state = source[source.index("    private var scoreSession"):source.index("    private var drumGroove")]
    production += "\n" + score_state.replace("private struct ScoreAttack", "struct ScoreAttack")
    if "private func fadeGuitar(" in source:
        production += "\n" + method(source, "fadeGuitar", "private")
    production += "\n" + method(source, "clearMetronomeBeats", "private")
    production += "\n" + method(source, "cacheGuitar", "private")
    production += "\n" + method(source, "setScoreSampleCount") + "\n" + method(source, "trimGuitarCache", "private")
    eligibility = next((line for line in source.splitlines() if "private var canPlayInstrument:" in line), "")
    interruption = method(source, "handleInterruption", "private") if "private func handleInterruption(" in source else ""
    foreground = method(source, "handleForeground", "private") if "private func handleForeground(" in source else ""
    bridge_queue = next(line for line in source.splitlines() if "override var methodQueue:" in line).replace("override ", "")
    swift = r'''
import Foundation
import Dispatch
func FTInstrumentWave(_ encoded: String, _ rate: Int32, _ gain: Double, _ drum: Bool) -> Data? {
    guard encoded == "ZkxhQw==", rate == 50854, gain == 0.625 else { return nil }
    return Data([1, 2, 3, 4])
}
typealias RCTPromiseResolveBlock = (Any?) -> Void
typealias RCTPromiseRejectBlock = (String?, String?, Error?) -> Void
let AVAudioSessionInterruptionTypeKey = "type"
let AVAudioSessionInterruptionWasSuspendedKey = "suspended"

struct ProcessInfo {
    static let processInfo = ProcessInfo()
    var systemUptime: TimeInterval { DispatchQueue.clock }
}

struct DispatchTime: Comparable {
    let seconds: Double
    var uptimeNanoseconds: UInt64 { UInt64((seconds * 1_000_000_000).rounded()) }
    static func < (left: DispatchTime, right: DispatchTime) -> Bool { left.seconds < right.seconds }
    static func now() -> DispatchTime { DispatchTime(seconds: DispatchQueue.clock) }
    static func + (time: DispatchTime, delay: Double) -> DispatchTime {
        DispatchTime(seconds: time.seconds + delay)
    }
}
final class DispatchQueue {
    static let main = DispatchQueue()
    static var current: DispatchQueue = main
    static var clock = 0.0
    var time = 0.0
    private var pendingItems: [DispatchWorkItem] = []
    private var deferredWork: [() -> Void] = []
    var deferAsync = false
    private var work: [(Double, Int, () -> Void)] = []
    private var serial = 0
    func asyncAfter(deadline: DispatchTime, execute: @escaping () -> Void) {
        serial += 1
        work.append((deadline.seconds, serial, execute))
    }
    func advance(_ seconds: Double) {
        let end = time + seconds
        while true {
            work.sort { $0.0 == $1.0 ? $0.1 < $1.1 : $0.0 < $1.0 }
            guard let first = work.first, first.0 <= end else { break }
            work.removeFirst()
            time = max(time, first.0)
            Self.clock = time
            async(execute: first.2)
        }
        time = end
        Self.clock = time
    }
    func stall(_ seconds: Double) { time += seconds; Self.clock = time }
    func async(execute: @escaping () -> Void) {
        if deferAsync { deferredWork.append(execute); return }
        let previous = Self.current
        Self.current = self
        defer { Self.current = previous }
        execute()
    }
    func async(execute item: DispatchWorkItem) { pendingItems.append(item) }
    func deliverAsync() {
        deferAsync = false
        let work = deferredWork
        deferredWork.removeAll()
        for item in work { async(execute: item) }
    }
    func deliverItems() {
        let items = pendingItems
        pendingItems.removeAll()
        for item in items { async { item.perform() } }
    }
    func reset() { work.removeAll(); pendingItems.removeAll(); time = 0; Self.clock = 0 }
}
enum DispatchTimeInterval { case microseconds(Int) }
enum DispatchSource {
    enum TimerFlags { case strict }
    static func makeTimerSource(flags: TimerFlags, queue: DispatchQueue) -> DispatchSourceTimer {
        DispatchSourceTimer(queue)
    }
}
final class DispatchSourceTimer {
    let queue: DispatchQueue
    var generation = 0
    var running = false
    var deadline: DispatchTime?
    var handler: (() -> Void)?
    init(_ queue: DispatchQueue) { self.queue = queue }
    func setEventHandler(handler: @escaping () -> Void) { self.handler = handler }
    func schedule(deadline: DispatchTime, leeway: DispatchTimeInterval) {
        self.deadline = deadline
        enqueue()
    }
    func resume() { running = true; enqueue() }
    func cancel() { running = false; generation += 1; handler = nil }
    func enqueue() {
        guard running, let deadline else { return }
        generation += 1
        let token = generation
        queue.asyncAfter(deadline: deadline) { [weak self] in
            guard let self, self.running && self.generation == token else { return }
            self.handler?()
        }
    }
}
final class AVAudioPlayer {
    init() {}
    weak var delegate: StringPlayer?
    init(contentsOf url: URL) throws {
        if url.lastPathComponent == "missing.m4a" { throw CocoaError(.fileReadNoSuchFile) }
        if url.lastPathComponent == "broken.m4a" { failedStarts = 1 }
    }
    var data: Data?
    init(data: Data) throws { self.data = data }
    var prepared = false
    var coldStarts = 0
    var pauses = 0
    func prepareToPlay() -> Bool { prepared = true; return true }
    var seeks = 0
    var currentTime = 0.0 { didSet { seeks += 1 } }
    var duration = 2.0
    var numberOfLoops = 0
    var volume: Float = 1
    var isPlaying = false
    var plays = 0
    var attackTimes: [Double] = []
    var stops = 0
    var fades: [(Float, Double)] = []
    var pendingFade: Float?
    func setVolume(_ target: Float, fadeDuration: Double) {
        fades.append((target, fadeDuration))
        if fadeDuration == 0 {
            volume = target
            pendingFade = nil
        } else { pendingFade = target }
    }
    var failedStarts = 0
    @discardableResult func play() -> Bool {
        if failedStarts > 0 { failedStarts -= 1; return false }
        if !prepared { coldStarts += 1; prepared = true }
        attackTimes.append(DispatchQueue.clock)
        plays += 1; isPlaying = true; return true
    }
    func pause() { pauses += 1; isPlaying = false }
    func stop() { stops += 1; isPlaying = false; prepared = false }
}
final class AudioEngine {
    var pauses = 0
    var stops = 0
    func pause() { pauses += 1 }
    func stop() { stops += 1 }
}
final class AVAudioSession {
    enum InterruptionType: UInt { case ended = 0, began = 1 }
    enum Category { case playback, playAndRecord }
    enum Mode { case `default`, measurement }
    enum Option: Hashable { case mixWithOthers, defaultToSpeaker, allowBluetooth }
    enum Permission { case granted }
    let recordPermission = Permission.granted
    var isInputAvailable = true
    var active = false
    struct SetActiveOptions: OptionSet {
        let rawValue: Int
        static let notifyOthersOnDeactivation = SetActiveOptions(rawValue: 1)
    }
    enum Failure: Error { case denied }
    static let instance = AVAudioSession()
    var category = Category.playback
    var deny = false
    var activations = 0
    var onActivation: (() -> Void)?
    var bufferRequests: [Double] = []
    var outputLatency: TimeInterval = 0
    func setPreferredIOBufferDuration(_ seconds: Double) throws {
        bufferRequests.append(seconds)
    }
    var activatedOnMain = false
    static func sharedInstance() -> AVAudioSession { instance }
    func setCategory(_ category: Category, mode: Mode, options: Set<Option> = []) throws {
        if deny { throw Failure.denied }
    }
    func setActive(_ active: Bool, options: SetActiveOptions = []) throws {
        if deny { throw Failure.denied }
        self.active = active
        if active {
            activations += 1
            onActivation?()
            activatedOnMain = DispatchQueue.current === DispatchQueue.main
        }
    }
}
final class UIApplication {
    enum State { case active, inactive, background }
    static let shared = UIApplication()
    var applicationState = State.active
}
final class StreamingTake {
    var onStop: (() -> Void)?
    init(url: URL) throws {}
    func start() throws {}
    func cancelStartup() {}
}
class Emitter {
    var emitterInvalidated = false
    var observing = true
    func invalidate() { observing = false; emitterInvalidated = true }
}
final class StringPlayer: Emitter {
    var recorder: StreamingTake?
    var processing = Set<String>()
    var lastTake: URL?
    var reserved: URL?
    var diskFull = false
    func localFile(_ path: String) throws -> URL { URL(fileURLWithPath: path) }
    func reserveActiveRecordingURL(_ songId: String) throws -> URL {
        if diskFull { throw CocoaError(.fileWriteOutOfSpace) }
        let url = URL(fileURLWithPath: "song-\(songId)-1.m4a")
        reserved = url
        return url
    }
    func releaseRecordingURL(_ url: URL) { reserved = nil }
    func removeRecordingFiles(_ url: URL) throws {}
    var player: AVAudioPlayer?
    var cue: AVAudioPlayer?
    var preparedStrings: [String: AVAudioPlayer] = [:]
    var preparedAlternates: [String: AVAudioPlayer] = [:]
    var preparedSizes: [String: Int] = [:]
    var preparedStringOrder: [String] = []
    var pendingFingerings: [String: [RCTPromiseResolveBlock]] = [:]
    let worker = DispatchQueue()
    let drumWorker = DispatchQueue()
    let control = DispatchQueue()
    var applicationActive: Bool { UIApplication.shared.applicationState == .active }
    var guitarStrings: [Int: AVAudioPlayer] = [:]
    var guitarFadeGeneration: UInt64 = 0
    var stringSessionActive = false
    var instrumentInterrupted = false
    var events: [String] = []
    var presentations: [[String: Double]] = []
    func sendEvent(withName name: String, body: [String: Double]) {
        precondition(name == "onScorePresentation" && observing)
        presentations.append(body)
    }
    var captureStops = 0
    var drumGroove: AVAudioPlayer?
    var drumGrooveGeneration: UInt64 = 0
    var drumGrooveGain: Float = 0
    var metronomeNode: AVAudioPlayer?
    var metronomeEngine: AudioEngine?
    var beatNodes: [AVAudioPlayer] = []
    var beatEngine: AudioEngine?
    var beatBuffers: [Int] = []
    func finishTake() { captureStops += 1 }
    var impacts: [Float] = []
    var lastGuitarImpact: TimeInterval = -.infinity
    var lastGuitarHapticPlayback: TimeInterval = -.infinity
    func playGuitarImpact(_ index: Int, intensity: Float) {
        precondition(DispatchQueue.current === DispatchQueue.main)
        impacts.append(intensity)
    }
    func sendEvent(withName name: String, body: [String: String]) {
        precondition(name == "onPerformanceAudio")
        events.append(body["state"]!)
    }
''' + bridge_queue + "\n" + eligibility + "\n" + production + "\n" + interruption + "\n" + foreground + r'''
}

func fresh() -> (StringPlayer, AVAudioPlayer, AVAudioPlayer) {
    DispatchQueue.main.reset()
    AVAudioSession.instance.deny = false
    AVAudioSession.instance.active = false
    AVAudioSession.instance.isInputAvailable = true
    AVAudioSession.instance.activations = 0
    AVAudioSession.instance.onActivation = nil
    AVAudioSession.instance.bufferRequests = []
    AVAudioSession.instance.outputLatency = 0
    UIApplication.shared.applicationState = .active
    let player = StringPlayer()
    let first = AVAudioPlayer()
    let second = AVAudioPlayer()
    player.preparedStrings = ["first": first, "second": second]
    return (player, first, second)
}

// Strokes and live fingerpicking share time with the click, never its voice.
do {
    let (player, down, up) = fresh()
    let keys = ["metronome:wood:sub", "metronome:wood:beat", "metronome:wood:accent"]
    let clicks = keys.map { _ in AVAudioPlayer() }
    for i in keys.indices { player.preparedStrings[keys[i]] = clicks[i] }
    let picked = (0..<6).map { _ in AVAudioPlayer() }
    for i in picked.indices { player.preparedStrings["s" + String(i)] = picked[i] }
    var accepted = false
    player.startGuitarClick(keys, gains: [0.4, 0.6, 0.8], beatMs: 500, division: 2, beats: 4,
                            accent: true, pulse: 0, delayMs: 0, vibration: true,
                            resolver: { accepted = ($0 as? Bool) == true }, rejecter: { _, _, _ in })
    precondition(accepted)
    for key in keys { player.preparedStrings.removeValue(forKey: key) }
    for n in 0..<32 {
        player.control.advance(n == 0 ? 0 : 0.25)
        DispatchQueue.main.deliverItems()
        if n < 16 { player.playGuitarString(n % 2 == 0 ? "first" : "second", index: n % 2 == 0 ? 1 : 5) }
        else {
            let i = [1, 3, 4, 5, 4, 3, 2, 3][n % 8]
            player.playGuitarString("s" + String(i), index: i)
        }
    }
    precondition(AVAudioSession.instance.bufferRequests == [0.005])
    precondition(down.plays == 8 && up.plays == 8 && picked.reduce(0) { $0 + $1.plays } == 16)
    precondition(clicks[0].plays == 16 && clicks[1].plays == 12 && clicks[2].plays == 4)
    let times = clicks.flatMap { $0.attackTimes }.sorted()
    for (i, time) in times.enumerated() { precondition(abs(time - Double(i) * 0.25) < 0.000001) }
    precondition(player.impacts.count == 16 && player.impacts.filter { $0 > 0.8 }.count == 4)
    player.stopGuitarClick()
    player.control.advance(2)
    precondition(clicks.reduce(0) { $0 + $1.plays } == 32 && player.guitarStrings[3] === picked[3])
}
// A delayed native callback skips expired subdivisions. A global stop also
// cancels a silent, haptic-only clock for which there is no sounding player.
do {
    let (player, click, _) = fresh()
    let key = "metronome:wood:beat"
    player.preparedStrings[key] = click
    player.startGuitarClick([key,key,key], gains: [0,0,0], beatMs: 300, division: 4, beats: 3,
                            accent: false, pulse: 1, delayMs: 75, vibration: true,
                            resolver: { precondition(($0 as? Bool) == true) }, rejecter: { _,_,_ in })
    player.control.stall(0.58)
    player.control.advance(0.03)
    DispatchQueue.main.deliverItems()
    precondition(player.impacts.count == 1 && click.plays == 0)
    player.stopPlayback()
    player.control.advance(1)
    DispatchQueue.main.deliverItems()
    precondition(player.impacts.count == 1)
}

// Drum loop decoding may finish late; a guitar stroke keeps its own attack.
do {
    let (player, down, _) = fresh()
    player.drumWorker.deferAsync = true
    player.startDrumGroove("AAAA", volume: 0.8)
    precondition(player.drumGroove == nil)
    player.playDynamicGuitarString("first", index: 0, volume: 0.7, haptics: 0)
    precondition(down.plays == 1 && down.attackTimes == [0])
    player.updateDrumGroove(0.4, haptics: 0)
    player.control.stall(0.12)
    player.drumWorker.deliverAsync()
    precondition(player.drumGroove?.isPlaying == true)
    precondition(player.drumGroove?.volume == Float(0.4))
    precondition(abs((player.drumGroove?.currentTime ?? 0) - 0.12) < 0.001)
    precondition(down.isPlaying && down.plays == 1)

    // Switching presets must not silence the current loop while decoding.
    let previousLoop = player.drumGroove!
    player.drumWorker.deferAsync = true
    player.startDrumGroove("AAAA", volume: 0.6)
    precondition(previousLoop.isPlaying)
    player.drumWorker.deliverAsync()
    precondition(!previousLoop.isPlaying && player.drumGroove?.isPlaying == true)

    // Join an existing chord clock across the seam of a two-second loop.
    player.drumWorker.deferAsync = true
    player.startDrumGrooveAt("AAAA", volume: 0.6, offset: 1.95)
    player.control.stall(0.12)
    player.drumWorker.deliverAsync()
    precondition(abs((player.drumGroove?.currentTime ?? 0) - 0.07) < 0.001)

    player.drumWorker.deferAsync = true
    player.startDrumGroove("AAAA", volume: 0.9)
    player.stopDrumGroove()
    player.drumWorker.deliverAsync()
    precondition(player.drumGroove == nil)
}

// A compressed bass request runs on the existing worker and caches both voices.
do {
    let (player, _, _) = fresh()
    player.worker.deferAsync = true
    var results: [Bool] = []
    let done: RCTPromiseResolveBlock = { results.append($0 as? Bool == true) }
    let reject: RCTPromiseRejectBlock = { _, _, _ in fatalError("Bass preparation failed") }
    player.prepareFingering("bass", wave: "bass-flac:50854:0.625:ZkxhQw==", resolver: done, rejecter: reject)
    player.prepareFingering("invalid", wave: "bass-flac:bad", resolver: done, rejecter: reject)
    precondition(results.isEmpty)
    player.worker.deliverAsync()
    precondition(results == [true, false])
    precondition(player.preparedStrings["bass"]?.data == Data([1, 2, 3, 4]))
    precondition(player.preparedAlternates["bass"]?.data == Data([1, 2, 3, 4]))
    player.prepareFingering("bass", wave: "", resolver: done, rejecter: reject)
    precondition(results == [true, false, true])
}

// Concurrent warm-up and touch requests share the same native voice pair.
do {
    let (player, _, _) = fresh()
    player.worker.deferAsync = true
    var results: [Bool] = []
    var first: AVAudioPlayer?
    let reject: RCTPromiseRejectBlock = { _, _, _ in fatalError("Preparation failed") }
    player.prepareFingering("mixed", wave: "AAAA", resolver: {
        results.append($0 as? Bool == true)
        first = player.preparedStrings["mixed"]
    }, rejecter: reject)
    player.prepareFingering("mixed", wave: "AAAA", resolver: {
        results.append($0 as? Bool == true)
        precondition(first === player.preparedStrings["mixed"])
    }, rejecter: reject)
    precondition(results.isEmpty)
    player.worker.deliverAsync()
    precondition(results == [true, true])
}

// A picked string immediately before each beat cannot swallow the beat. The
// clock handoff preserves the direct downbeat; canceling the clock keeps touch feedback.
do {
    let (player, _, _) = fresh()
    let key = "metronome:wood:beat"
    player.preparedStrings[key] = AVAudioPlayer()
    player.pluckGuitarString("first", index: 1)
    player.pluckGuitarString("second", index: 5)
    player.playDynamicGuitarString(key, index: 6, volume: 0, haptics: 0.82)
    player.startGuitarClick([key,key,key], gains: [0,0,0], beatMs: 200, division: 2, beats: 3,
                            accent: true, pulse: 1, delayMs: 100, vibration: true,
                            resolver: { precondition(($0 as? Bool) == true) }, rejecter: { _,_,_ in })
    DispatchQueue.main.deliverItems()
    precondition(player.impacts == [1, 0.82])
    for _ in 0..<2 {
        player.control.advance(0.19)
        player.pluckGuitarString("first", index: 1)
        player.pluckGuitarString("second", index: 5)
        DispatchQueue.main.deliverItems()
        player.control.advance(0.01)
        DispatchQueue.main.deliverItems()
    }
    precondition(player.impacts == [1, 0.82, 1, 0.48, 1, 0.48])
    player.control.advance(0.199)
    player.pluckGuitarString("first", index: 1)
    player.control.advance(0.002)
    player.stopGuitarClick()
    DispatchQueue.main.deliverItems()
    precondition(player.impacts == [1, 0.82, 1, 0.48, 1, 0.48, 1])
    // An OS interruption also cancels touch and direct-beat feedback already on main.
    player.control.advance(0.15)
    player.pluckGuitarString("second", index: 5)
    player.playDynamicGuitarString(key, index: 6, volume: 0, haptics: 0.82)
    player.handleInterruption(Notification(name: Notification.Name("interruption"), userInfo: [AVAudioSessionInterruptionTypeKey: UInt(1)]))
    DispatchQueue.main.deliverItems()
    precondition(player.impacts.count == 7 && player.instrumentInterrupted)
}
// A physical string still sounds immediately after an accent. Its vibration
// respects the last delivered beat so that it cannot mask the accent.
do {
    let (player, string, _) = fresh()
    let key = "metronome:wood:accent"
    player.preparedStrings[key] = AVAudioPlayer()
    player.playDynamicGuitarString(key, index: 6, volume: 0, haptics: 0.82)
    DispatchQueue.main.deliverItems()
    player.control.advance(0.01)
    player.pluckGuitarString("first", index: 1)
    DispatchQueue.main.deliverItems()
    precondition(string.plays == 1 && player.impacts == [0.82])
    player.control.advance(0.13)
    player.pluckGuitarString("first", index: 1)
    DispatchQueue.main.deliverItems()
    precondition(string.plays == 2 && player.impacts == [0.82, 1])
}

// The real bridge queue selection must keep audio activation off main.
do {
    let (player, first, _) = fresh()
    player.methodQueue.async { player.playGuitarString("first", index: 0) }
    precondition(first.plays == 1 && !AVAudioSession.instance.activatedOnMain,
                 "Audio session activation ran on the main queue")
    player.methodQueue.async { player.stopPlayback() }
    precondition(!first.isPlaying && player.guitarStrings.isEmpty)
}

// One tick at quarter BPM400 lasts 6.25ms. The command must start its voice
// before the transport releases it; a deferred 10ms attack loses this note.
do {
    let (player, first, _) = fresh()
    player.playGuitarString("first", index: 0)
    precondition(first.plays == 1, "A short note's attack was deferred")
    player.control.advance(0.00625)
    player.stopGuitarString(0)
    player.control.advance(0.1)
    precondition(first.plays == 1 && !first.isPlaying, "Released note started late")
    precondition(player.guitarStrings.isEmpty)
}
// A scheduled release from an earlier gate must not stop a new attack that
// reuses the same prepared player on the same physical string.
do {
    let (player, first, _) = fresh()
    player.playGuitarString("first", index: 0)
    player.stopGuitarString(0)
    precondition(first.pendingFade == 0)
    player.control.advance(0.005)
    player.playGuitarString("first", index: 0)
    first.currentTime = 0.003
    let stops = first.stops
    player.control.advance(0.1)
    precondition(first.plays == 2 && first.isPlaying && first.stops == stops)
    precondition(first.currentTime == 0.003, "Stale cleanup rewound the new attack")
    precondition(first.fades.last!.0 == 0.22 && first.fades.last!.1 == 0)
    precondition(first.pendingFade == nil, "A previous release fade was not cancelled")
}
// Repeated notes and A -> B -> A transitions retain only the current voice;
// deferred cleanup cannot silence a player that has become current again.
do {
    let (player, first, second) = fresh()
    player.playGuitarString("first", index: 0)
    player.playGuitarString("first", index: 0)
    precondition(first.plays == 2 && first.pauses == 1)
    player.playGuitarString("second", index: 0)
    player.control.advance(0.005)
    player.playGuitarString("first", index: 0)
    let stops = first.stops
    player.control.advance(0.1)
    precondition(first.plays == 3 && first.isPlaying && first.stops == stops)
    precondition(!second.isPlaying && player.guitarStrings[0] === first)
    precondition(AVAudioSession.instance.activations == 1)
}
// A paused player retains its playback position. Rewind after its fade,
// before either half of the prepared pair is needed by another short note.
do {
    let (player, _, _) = fresh()
    player.prepareFingering("short", wave: "AAAA", resolver: { precondition($0 as? Bool == true) }, rejecter: { _, _, _ in fatalError("Preparation failed") })
    let first = player.preparedStrings["short"]!
    for _ in 0..<4 {
        let voice = player.preparedStrings["short"]!
        let seeks = voice.seeks
        player.playGuitarString("short", index: 5)
        precondition(voice.isPlaying && voice.seeks == seeks, "Seek on prepared attack")
        voice.currentTime = 0.0625
        player.stopGuitarString(5)
        player.control.advance(0.005)
        precondition(voice.currentTime == 0.0625 && voice.isPlaying)
        player.control.advance(0.020)
        precondition(!voice.isPlaying && voice.currentTime == 0 && voice.prepared)
    }
    precondition(first.plays == 2 && first.coldStarts == 0)
}
// Exercise the real cache preparation, bridge attack and release methods. The
// retired player must keep its prepared resources until the next rapid attack.
do {
    let (player, _, _) = fresh()
    player.prepareFingering("pluck", wave: "AAAA", resolver: { precondition($0 as? Bool == true) }, rejecter: { _, _, _ in fatalError("Preparation failed") })
    let first = player.preparedStrings["pluck"]!
    let second = player.preparedAlternates["pluck"]!
    for index in 0..<24 {
        let current = index.isMultiple(of: 2) ? first : second
        let previous = index.isMultiple(of: 2) ? second : first
        player.playGuitarString("pluck", index: 2)
        precondition(player.guitarStrings[2] === current && current.isPlaying)
        if index > 0 { precondition(previous.fades.last?.1 == 0.008) }
        player.control.advance(0.015)
        precondition(current.isPlaying && !previous.isPlaying)
    }
    player.stopGuitarString(2)
    player.control.advance(0.025)
    precondition(first.plays == 12 && second.plays == 12)
    precondition(first.coldStarts + second.coldStarts == 0)
    precondition(first.stops + second.stops == 0)
    precondition(!first.isPlaying && !second.isPlaying)
    // Retire A twice within one fade window. Its first callback must not
    // truncate its second release tail while B is sounding.
    player.playGuitarString("pluck", index: 2) // A
    player.control.advance(0.003)
    player.playGuitarString("pluck", index: 2) // B, retire A
    player.control.advance(0.003)
    player.playGuitarString("pluck", index: 2) // A again
    player.control.advance(0.003)
    player.playGuitarString("pluck", index: 2) // B, retire A again
    player.control.advance(0.006)
    precondition(first.isPlaying && second.isPlaying, "Stale cleanup cut a new fade")
    player.control.advance(0.006)
    precondition(!first.isPlaying && second.isPlaying)
}
// A cue keeps its player while a string repeatedly uses the same WAV. The
// same sample can also sound on a second physical string without stealing it.
do {
    let (player, _, _) = fresh()
    player.prepareFingering("shared", wave: "AAAA", resolver: { precondition($0 as? Bool == true) }, rejecter: { _, _, _ in fatalError("Preparation failed") })
    player.playPreparedGuitar("shared")
    let cue = player.cue!
    for _ in 0..<12 {
        player.playGuitarString("shared", index: 2)
        player.control.advance(0.015)
        precondition(cue.isPlaying && cue.plays == 1 && player.guitarStrings[2] !== cue)
    }
    let string = player.guitarStrings[2]!
    player.playGuitarString("shared", index: 3)
    precondition(player.guitarStrings[3]?.isPlaying == true && player.guitarStrings[3] !== string)
    player.stopGuitarString(3)
    player.control.advance(0.025)
    precondition(cue.isPlaying && string.isPlaying && cue.plays == 1 && string.plays == 12)
}
// Play uses slots 7 and 8 for successive sweeps of one chord. Replacing
// one slot must not mute the preceding sweep on the other slot.
for alternating in [false, true] {
    let (player, _, _) = fresh()
    for key in ["down", "up"] {
        player.prepareFingering(key, wave: "AAAA", resolver: { precondition($0 as? Bool == true) },
                                rejecter: { _, _, _ in fatalError("Preparation failed") })
    }
    for i in 0..<16 {
        let slot = 7 + i % 2
        let previous = player.guitarStrings[15 - slot]
        let key = alternating && slot == 8 ? "up" : "down"
        player.playDynamicGuitarString(key, index: slot, volume: 0.85, haptics: 0)
        player.control.advance(0.12)
        precondition(player.guitarStrings[slot]?.isPlaying == true)
        if i > 0 {
            precondition(previous?.isPlaying == true && previous?.pendingFade == nil)
            precondition(player.guitarStrings[slot] !== previous)
        }
    }
    player.stopPlayback()
    precondition(player.guitarStrings.isEmpty)
}
// Two batches share a native monotonic timeline, including same-string
// 128th notes and simultaneous voices. JS sends no commands in between attacks.
func score(_ key: String, _ string: Int, _ at: Double, _ end: Double) -> [String: Any] {
    ["key": key, "string": string, "atMs": at, "endMs": end]
}
// A paused player can resume later than the entire score gate on device.
// Check lifecycle and ownership here. Only a device can verify audible onsets.
do {
    let (player, _, held) = fresh()
    player.prepareFingering("repeat", wave: "AAAA", resolver: { precondition($0 as? Bool == true) },
                            rejecter: { _, _, _ in preconditionFailure() })
    let pair = [player.preparedStrings["repeat"]!, player.preparedAlternates["repeat"]!]
    player.playGuitarString("second", index: 1)
    let notes = (0..<8).map { i -> [String: Any] in
        let at = Double(i) * 500
        return score("repeat", 5, at, at + 62.5)
    }
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: notes)
    player.control.advance(0.001)
    for i in 0..<8 {
        let voice = pair[i % 2]
        precondition(player.guitarStrings[5] === voice && voice.isPlaying)
        voice.currentTime = 0.0625
        player.control.advance(0.07)
        precondition(voice.isPlaying && voice.stops == i / 2)
        player.control.advance(0.03)
        precondition(voice.stops == i / 2 + 1 && voice.pauses == 0)
        precondition(voice.currentTime == 0 && voice.prepared && voice.coldStarts == 0)
        precondition(player.guitarStrings[1] === held && held.isPlaying && held.stops == 0)
        player.control.advance(0.4)
    }
    precondition(pair.allSatisfy { $0.plays == 4 })
}
do {
    let (player, _, _) = fresh()
    AVAudioSession.instance.outputLatency = 0.125
    player.playGuitarString("second", index: 2)
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: [score("first", 1, 20, 50), score("first", 1, 50, 80)])
    precondition(player.presentations.isEmpty)
    player.control.advance(0.09)
    precondition(player.presentations == [["session": 1, "delayMs": 125]])
    AVAudioSession.instance.outputLatency = .nan
    player.scheduleScoreNotes(2, elapsedMs: 0, notes: [score("first", 1, 0, 30), score("first", 1, 30, 60)])
    precondition(player.presentations.count == 1)
    AVAudioSession.instance.outputLatency = 0.0625
    player.control.advance(0.04)
    precondition(player.presentations.count == 2 && player.presentations.last == ["session": 2, "delayMs": 62.5])
    player.observing = false
    player.scheduleScoreNotes(3, elapsedMs: 0, notes: [score("second", 2, 0, 50)])
    precondition(player.presentations.count == 2)
}
do {
    let (player, first, second) = fresh()
    let stepMs = 9.375
    let phrase = (0..<32).map { index in
        score("first", 2, Double(index) * stepMs, Double(index + 1) * stepMs)
    }
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: Array(phrase.prefix(16)) + [score("second", 5, 0, 100)])
    player.control.advance(0.10)
    // Simulate another bridge delivery with stale JS elapsed time. Its notes
    // must retain the epoch established by the first batch.
    player.scheduleScoreNotes(1, elapsedMs: 85, notes: Array(phrase.suffix(16)))
    player.control.advance(0.25)
    precondition(first.plays == 32 && second.plays == 1)
    for (i, time) in first.attackTimes.enumerated() {
        precondition(abs(time * 1000 - Double(i) * stepMs) < 0.001)
    }
    precondition(!first.isPlaying && !second.isPlaying && player.guitarStrings.isEmpty)
}
// Changing the output during a sustained note or a rest must refresh the
// audible clock without waiting for another attack or replaying the note.
for length in [100.0, 2500.0] {
    let (player, first, second) = fresh()
    AVAudioSession.instance.outputLatency = 0.025
    player.scheduleScoreNotes(7, elapsedMs: 0, notes: [
        score("first", 0, 0, length), score("second", 0, 3000, 3250)
    ])
    player.control.advance(0.5)
    AVAudioSession.instance.outputLatency = 0.150
    player.reportScoreDelay()
    player.reportScoreDelay()
    precondition(player.presentations == [["session": 7, "delayMs": 25], ["session": 7, "delayMs": 150]],
                 "Stale route delay at \(length) ms: \(player.presentations)")
    precondition(first.plays == 1 && second.plays == 0)
    player.control.advance(2.6)
    precondition(second.attackTimes == [3.0] && player.presentations.count == 2)
    player.cancelScoreNotes(7, keepAtMs: [])
    AVAudioSession.instance.outputLatency = 0.020
    player.reportScoreDelay()
    precondition(player.presentations.count == 2)
}
// A queued opening is not an audible session. Ignore unusable route values
// and accept the next valid delay without another attack.
do {
    let (player, first, _) = fresh()
    AVAudioSession.instance.outputLatency = 0.050
    player.scheduleScoreNotes(8, elapsedMs: 0, notes: [score("first", 0, 100, 800)])
    player.reportScoreDelay()
    precondition(player.presentations.isEmpty)
    player.control.advance(0.2)
    AVAudioSession.instance.outputLatency = .nan
    player.reportScoreDelay()
    AVAudioSession.instance.outputLatency = 0.020
    player.reportScoreDelay()
    precondition(player.presentations == [["session": 8, "delayMs": 50], ["session": 8, "delayMs": 20]])
    player.stopPlayback()
    AVAudioSession.instance.outputLatency = 0.125
    player.reportScoreDelay()
    precondition(player.presentations.count == 2 && !first.isPlaying)
}
// A route change without a listener must not suppress the next valid report.
do {
    let (player, first, _) = fresh()
    AVAudioSession.instance.outputLatency = 0.050
    player.scheduleScoreNotes(9, elapsedMs: 0, notes: [
        score("first", 0, 0, 200), score("first", 0, 500, 750)
    ])
    player.observing = false
    AVAudioSession.instance.outputLatency = 0.125
    player.reportScoreDelay()
    precondition(player.presentations.count == 1)
    player.observing = true
    player.control.advance(0.6)
    precondition(first.plays == 2 && player.presentations.last == ["session": 9, "delayMs": 125],
                 "Route change lost while listener was detached")
}
// Running out of events during a rest must not reset the score epoch.
do {
    let (player, first, second) = fresh()
    AVAudioSession.instance.outputLatency = 0.025
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: [score("first", 0, 0, 250)])
    player.control.advance(0.55)
    player.scheduleScoreNotes(1, elapsedMs: 500, notes: [score("second", 0, 4500, 4750)])
    player.control.advance(0.45)
    player.scheduleScoreNotes(1, elapsedMs: 950, notes: [score("first", 0, 4750, 4950)])
    player.control.advance(4.05)
    precondition(first.attackTimes == [0, 4.75] && second.attackTimes == [4.5])
    precondition(player.presentations == [["session": 1, "delayMs": 25]])
    precondition(player.guitarStrings.isEmpty)
}
// Repeats submitted before the first pass ends keep one clock and one
// presentation report, including the two intervals used on Android.
for step in [250.0, 300.0] {
    let (player, first, second) = fresh()
    AVAudioSession.instance.outputLatency = 0.0625
    for pass in 0..<3 {
        let start = Double(pass) * 2 * step
        player.scheduleScoreNotes(1, elapsedMs: Double(pass) * 100, notes: [
            score("first", 0, start, start + step), score("second", 0, start + step, start + 2 * step)
        ])
        player.control.advance(0.1)
    }
    player.control.advance(2)
    let attacks = (first.attackTimes + second.attackTimes).sorted()
    precondition(attacks.count == 6 && player.guitarStrings.isEmpty)
    for (i, time) in attacks.enumerated() {
        precondition(abs(time * 1000 - Double(i) * step) < 0.001)
    }
    precondition(player.presentations == [["session": 1, "delayMs": 62.5]])
}
// A bridge reload can happen without a JS stop, including without listeners.
for listening in [false, true] {
    let (player, first, second) = fresh()
    player.observing = listening
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: [
        score("first", 0, 0, 300), score("second", 7, 100, 300)
    ])
    precondition(first.isPlaying && second.plays == 0)
    player.invalidate()
    player.control.advance(0.15)
    print("Bridge reload: active", player.guitarStrings.count, "queued attacks fired", second.plays)
    precondition(player.emitterInvalidated && !first.isPlaying && second.plays == 0 && player.guitarStrings.isEmpty)
    UIApplication.shared.applicationState = .active
    player.handleForeground()
    player.scheduleScoreNotes(2, elapsedMs: 0, notes: [score("second", 7, 0, 300)])
    player.playGuitarString("first", index: 0)
    player.control.advance(0.15)
    precondition(first.plays == 1 && second.plays == 0)
}
do {
    let (player, _, _) = fresh()
    player.playTake("song-1-1.m4a", resolver: { _ in }, rejecter: { _, _, _ in preconditionFailure() })
    precondition(player.player?.isPlaying == true)
    player.invalidate()
    player.emit("saved", uri: "song-1-1.m4a")
    precondition(player.player == nil && player.events.isEmpty, "Events during teardown: \(player.events)")
}
// A wide chord needs distinct samples until the score queue owns them.
for count in [29, 36, 60] {
    let (player, _, _) = fresh()
    player.setScoreSampleCount(count)
    var chord: [[String: Any]] = []
    for index in 0..<count {
        let key = "wide-\(index)"
        player.cacheGuitar(key, player: AVAudioPlayer(), bytes: 264688)
        chord.append(score(key, index < 6 ? index : index + 1, 50, 150))
    }
    for i in 0..<4 { player.cacheGuitar("preview-\(i)", player: AVAudioPlayer(), bytes: 12) }
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: chord)
    player.setScoreSampleCount(0)
    precondition(player.preparedStringOrder.count == 32)
    player.control.advance(0.051)
    print("Wide chord:", count, "started:", player.guitarStrings.count)
    precondition(player.guitarStrings.count == count, "Wide chord lost samples before the attack")
    player.control.advance(0.15)
    precondition(player.guitarStrings.isEmpty)
}
// Adjacent gates release before the next attack. Evicting the prepared key
// must not make the new attack reuse the player that is still fading out.
for evict in [false, true] {
    let (player, _, _) = fresh()
    player.prepareFingering("pluck", wave: "AAAA", resolver: { precondition($0 as? Bool == true) },
                            rejecter: { _, _, _ in fatalError("Preparation failed") })
    let a = player.preparedStrings["pluck"]!
    let b = player.preparedAlternates["pluck"]!
    let notes = (1...8).map { i in score("pluck", 0, Double(i * 10), Double((i + 1) * 10)) }
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: notes)
    if evict {
        for i in 0..<32 { player.cacheGuitar("other-\(i)", player: AVAudioPlayer(), bytes: 8) }
        precondition(player.preparedStrings["pluck"] == nil)
    }
    player.control.advance(0.025)
    precondition(a.plays == 1 && b.plays == 1 && a.pendingFade == 0 && b.isPlaying,
                 "Adjacent attacks after eviction=\(evict) reused a fading player: \(a.plays)/\(b.plays)")
    player.control.advance(0.10)
    precondition(a.plays == 4 && b.plays == 4 && !a.isPlaying && !b.isPlaying)
}
// An accepted attack retains its sample through LRU eviction. A live attack
// then takes over that string, even when it reuses exactly the same player.
do {
    let (player, first, _) = fresh()
    player.scheduleScoreNotes(4, elapsedMs: 220, notes: [score("first", 1, 230, 265)])
    player.preparedStrings.removeValue(forKey: "first")
    player.control.advance(0.016)
    precondition(first.plays == 1)
    player.preparedStrings["first"] = first
    player.playGuitarString("first", index: 1)
    player.control.advance(0.10)
    precondition(first.plays == 2 && first.isPlaying && player.guitarStrings[1] === first)
}
// A speed rebase keeps the sounding voice. Stale releases, pending attacks,
// and delayed bridge calls from canceled sessions cannot take ownership.
do {
    let (player, first, second) = fresh()
    player.scheduleScoreNotes(10, elapsedMs: 0, notes: [score("first", 0, 0, 60), score("second", 0, 80, 100)])
    player.control.advance(0.025)
    player.cancelScoreNotes(10, keepAtMs: [0, -1, -1, -1, -1, -1])
    player.cancelScoreNotes(10, keepAtMs: []) // Already handed to JS, even before session 11.
    precondition(first.pendingFade == nil && player.guitarStrings[0] === first, "duplicate cancellation")
    player.scheduleScoreNotes(10, elapsedMs: 25, notes: [score("second", 0, 30, 45)])
    player.control.advance(0.09)
    precondition(first.plays == 1 && first.isPlaying && second.plays == 0)
    player.scheduleScoreNotes(11, elapsedMs: 0, notes: [score("second", 0, 15, 65)])
    player.cancelScoreNotes(10, keepAtMs: [])
    player.control.advance(0.035)
    precondition(second.plays == 1 && second.isPlaying)
    player.stopPlayback()
    player.scheduleScoreNotes(11, elapsedMs: 35, notes: [score("second", 0, 36, 60)])
    player.control.advance(0.20)
    precondition(second.plays == 1 && !second.isPlaying && player.guitarStrings.isEmpty)
}
// When the native clock advanced to the successor on a string, or JS has
// already passed a different gate, drop its release and silence only its voice.
do {
    let (player, first, second) = fresh()
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: [
        score("first", 2, 0, 20), score("second", 2, 20, 90)
    ])
    player.control.advance(0.025)
    precondition(second.plays == 1 && second.isPlaying)
    player.cancelScoreNotes(1, keepAtMs: [-1, -1, 0, -1, -1, -1])
    player.control.advance(0.030)
    precondition(!first.isPlaying && !second.isPlaying && player.guitarStrings.isEmpty)
    player.scheduleScoreNotes(2, elapsedMs: 0, notes: [score("first", 2, 0, 100)])
    player.cancelScoreNotes(2, keepAtMs: [])
    player.control.advance(0.030)
    precondition(!first.isPlaying && player.guitarStrings.isEmpty)
}
// The same physical string can sound on separate guitar tracks.
do {
    let (player, first, second) = fresh()
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: [
        score("first", 0, 0, 100), score("second", 7, 0, 30),
        score("second", 6, 0, 30)
    ])
    precondition(player.guitarStrings[0] === first && player.guitarStrings[7] === second)
    precondition(player.guitarStrings[6] == nil)
    player.control.advance(0.050)
    precondition(first.isPlaying && !second.isPlaying && player.guitarStrings[7] == nil)
}
// A sustained unison on another track must not force the repeating part to
// rewind the player that has just entered its release.
for evict in [false, true] {
    let (player, _, _) = fresh()
    player.prepareFingering("shared", wave: "AAAA", resolver: { precondition($0 as? Bool == true) },
                            rejecter: { _, _, _ in fatalError("Preparation failed") })
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: [
        score("shared", 0, 0, 300), score("shared", 7, 0, 100), score("shared", 7, 101, 220)
    ])
    let held = player.guitarStrings[0]!
    let previous = player.guitarStrings[7]!
    if evict {
        player.preparedStrings.removeAll()
        player.preparedAlternates.removeAll()
    }
    player.control.advance(0.105)
    let current = player.guitarStrings[7]!
    precondition(current !== previous && previous.isPlaying && previous.pendingFade == 0,
                 "The new attack interrupted the previous unison release")
    precondition(current.attackTimes == [0.101] && held.isPlaying && held.plays == 1)
    player.control.advance(0.030)
    precondition(!previous.isPlaying && current.isPlaying && held.isPlaying)
    player.control.advance(0.2)
    precondition(!current.isPlaying && !held.isPlaying)
}
// Refill a full transport window on either side of the release timer callback.
for refillMs in [100, 62, 63] {
    let (player, _, _) = fresh()
    player.prepareFingering("shared", wave: "AAAA", resolver: { precondition($0 as? Bool == true) },
                            rejecter: { _, _, _ in preconditionFailure() })
    func chord(_ at: Double) -> [[String: Any]] {
        (0..<128).map { score("shared", $0 < 6 ? $0 : $0 + 1, at, at + 62.5) }
    }
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: chord(0) + chord(125))
    for beat in 0..<3 {
        if beat > 0 { player.control.advance(0.025) }
        let voices = player.guitarStrings
        precondition(voices.count == 128 && voices[6] == nil,
                     "Refill at \(refillMs) ms, beat \(beat): \(voices.count) voices")
        precondition(voices.values.allSatisfy { $0.isPlaying && $0.attackTimes.last == Double(beat) * 0.125 })
        if beat == 0 && refillMs != 100 {
            // JS has retired the first chord. Its native release is either
            // 0.5 ms away (bridge jitter) or 0.5 ms overdue (late timer).
            let delay = Double(refillMs) / 1000
            player.control.stall(delay)
            player.scheduleScoreNotes(1, elapsedMs: 63, notes: chord(250))
            if refillMs == 62 { precondition(player.guitarStrings.count == 128) }
            player.control.advance(0.1 - delay)
        } else {
            player.control.advance(0.1)
        }
        precondition(player.guitarStrings.isEmpty)
        if beat == 0 && refillMs == 100 { player.scheduleScoreNotes(1, elapsedMs: 100, notes: chord(250)) }
    }
}
// A blocked control queue can still contain both events for every expired
// note. The new window must fit without replaying the missed attacks.
do {
    let (player, first, _) = fresh()
    let expired = (0..<256).map { score("first", 0, Double($0), Double($0 + 1)) }
    let next = (0..<256).map { score("first", 0, 300 + Double($0), 301 + Double($0)) }
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: Array(expired.dropFirst()) + [score("first", 0, 256, 257)])
    player.control.stall(0.26)
    player.scheduleScoreNotes(1, elapsedMs: 260, notes: next)
    precondition(first.plays == 0)
    player.control.advance(0.35)
    precondition(first.plays == 256 && player.guitarStrings.isEmpty)
}
// A large unison arrangement shares six sample keys but needs independent
// players and releases for every track, even after native cache eviction.
for tracks in [8, 16] {
    let (player, _, _) = fresh()
    var chord: [[String: Any]] = []
    for string in 0..<6 {
        let key = "unison-\(string)"
        player.prepareFingering(key, wave: "AAAA", resolver: { precondition($0 as? Bool == true) },
                                rejecter: { _, _, _ in fatalError("Preparation failed") })
        for part in 0..<tracks {
            let slot = part == 0 ? string : part * 6 + 1 + string
            chord.append(score(key, slot, 100, part.isMultiple(of: 2) ? 200 : 400))
        }
    }
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: chord)
    player.preparedStrings.removeAll()
    player.preparedAlternates.removeAll()
    player.control.advance(0.15)
    let voices = player.guitarStrings
    precondition(voices[6] == nil && voices.count == tracks * 6)
    precondition(Set(voices.values.map { ObjectIdentifier($0) }).count == voices.count)
    precondition(voices.values.allSatisfy { $0.attackTimes == [0.1] && $0.isPlaying })
    player.control.advance(0.10)
    precondition(player.guitarStrings.count == tracks * 3)
    for (slot, voice) in voices {
        let part = slot < 6 ? 0 : (slot - 1) / 6
        precondition(voice.isPlaying == !part.isMultiple(of: 2))
    }
    player.cancelScoreNotes(1, keepAtMs: [])
    player.control.advance(0.20)
    precondition(player.guitarStrings.isEmpty && voices.values.allSatisfy { !$0.isPlaying })
}
// A transferred gate remains trackable through a new session on another string.
// Its delayed JS release must ignore a replacement score or live attack.
do {
    let (player, first, second) = fresh()
    player.scheduleScoreNotes(20, elapsedMs: 0, notes: [score("first", 1, 0, 60)])
    player.releaseScoreString(20, string: 1, atMs: 0)
    precondition(player.guitarStrings[1] === first)
    player.cancelScoreNotes(20, keepAtMs: [-1, 0, -1, -1, -1, -1])
    player.scheduleScoreNotes(21, elapsedMs: 0, notes: [score("second", 5, 0, 100)])
    player.cancelScoreNotes(22, keepAtMs: []) // Future cancellation cannot cut either string.
    player.control.advance(0.070)
    precondition(first.isPlaying && second.isPlaying)
    player.releaseScoreString(20, string: 1, atMs: 0)
    player.control.advance(0.025)
    precondition(!first.isPlaying && second.isPlaying)
    player.scheduleScoreNotes(22, elapsedMs: 0, notes: [score("first", 1, 0, 120)])
    player.control.advance(0.015)
    precondition(first.plays == 1)
    player.scheduleScoreNotes(23, elapsedMs: 0, notes: [score("first", 1, 0, 80)])
    player.cancelScoreNotes(23, keepAtMs: [-1, 0, -1, -1, -1, -1])
    player.scheduleScoreNotes(24, elapsedMs: 0, notes: [score("second", 1, 0, 80)])
    player.releaseScoreString(23, string: 1, atMs: 0)
    precondition(second.isPlaying && player.guitarStrings[1] === second)
    player.cancelScoreNotes(24, keepAtMs: [-1, 0, -1, -1, -1, -1])
    player.playGuitarString("first", index: 1)
    player.releaseScoreString(24, string: 1, atMs: 0)
    player.control.advance(0.025)
    precondition(first.isPlaying && player.guitarStrings[1] === first)
}
// Activation can block after the timer has already admitted a short note.
for failures in 0...1 {
    let (player, first, second) = fresh()
    player.stringSessionActive = failures == 1
    first.failedStarts = failures
    AVAudioSession.instance.onActivation = { player.control.stall(0.05) }
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: [score("first", 0, 0, 20), score("second", 0, 20, 100)])
    AVAudioSession.instance.onActivation = nil
    precondition(first.plays == 0 && second.plays == 1 && second.isPlaying, "expired attack")
    player.control.advance(0.07)
    precondition(!second.isPlaying)
}
// A failed replacement must leave the original voice and its release intact.
do {
    let (player, first, second) = fresh()
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: [score("first", 0, 0, 100)])
    second.failedStarts = 2
    player.playGuitarString("second", index: 0)
    precondition(first.pendingFade == nil && player.guitarStrings[0] === first, "failed replacement")
    player.control.advance(0.11)
    precondition(first.pendingFade == 0 && player.guitarStrings[0] == nil)
    player.control.advance(0.02)
    precondition(!first.isPlaying && !second.isPlaying)
    player.playGuitarString("first", index: 0)
    first.failedStarts = 2
    player.playGuitarString("first", index: 0)
    precondition(!first.isPlaying && player.guitarStrings[0] == nil)
}
// If even the native control queue was suspended, advance to the one
// still-sounding gate without replaying a burst of expired attacks.
do {
    let (player, first, _) = fresh()
    let notes = (1...9).map { i in score("first", 3, Double(i * 10), Double(i * 10 + 8)) }
    player.scheduleScoreNotes(1, elapsedMs: 0, notes: notes)
    player.control.stall(0.084)
    player.control.advance(0.040)
    precondition(first.attackTimes.count == 2)
    precondition(abs(first.attackTimes[0] - 0.084) < 0.00001 && abs(first.attackTimes[1] - 0.090) < 0.00001)
    precondition(!first.isPlaying && player.guitarStrings.isEmpty)
}
// A sustained note and a later attack can both exceed the old 250 ms window.
do {
    let (player, first, _) = fresh()
    player.scheduleScoreNotes(1, elapsedMs: 200, notes: [
        score("first", 2, 600, 620), score("first", 2, 200, 490)
    ])
    player.control.advance(0.27)
    precondition(first.isPlaying && first.plays == 1)
    player.control.advance(0.08)
    precondition(!first.isPlaying)
    player.control.advance(0.06)
    precondition(first.isPlaying && first.plays == 2)
    player.control.advance(0.09)
    precondition(!first.isPlaying)
}
// Refuse expired notes, invalid voices and unbounded scheduling requests.
do {
    let (player, first, second) = fresh()
    player.scheduleScoreNotes(1, elapsedMs: 200, notes: [
        score("first", 0, 80, 180), score("first", -1, 210, 225),
        score("first", 2, 4301, 4321), score("first", 2, 200, 60201),
        score("missing", 0, 210, 220), score("first", 2, .nan, 215),
        score("second", 5, 180, 220)
    ])
    player.control.advance(4.20)
    precondition(first.plays == 0 && second.plays == 1 && !second.isPlaying)
}
// Each physical string remains independent.
do {
    let (player, first, second) = fresh()
    player.playGuitarString("first", index: 0)
    player.playGuitarString("second", index: 5)
    player.stopGuitarString(0)
    player.control.advance(0.1)
    precondition(!first.isPlaying && second.isPlaying)
    precondition(player.guitarStrings[5] === second)
}
// Dedicated beat-stop keeps guitar and click caches intact; global stop owns
// the full cleanup and must leave no delayed attack able to restart a voice.
do {
    let (player, first, second) = fresh()
    let engine = AudioEngine()
    let click = AVAudioPlayer()
    player.beatEngine = engine
    player.beatNodes = [click]
    player.beatBuffers = [1, 2, 3]
    click.play()
    player.playGuitarString("first", index: 0)
    player.stopMetronomeBeats()
    precondition(first.isPlaying && !click.isPlaying && engine.pauses == 1 && engine.stops == 0)
    precondition(player.beatBuffers == [1, 2, 3] && player.beatNodes.count == 1)
    player.playGuitarString("second", index: 0)
    player.stopPlayback()
    precondition(player.guitarStrings.isEmpty && !second.isPlaying && !player.stringSessionActive)
    precondition(player.beatNodes.isEmpty && player.beatBuffers.isEmpty && player.beatEngine == nil)
    precondition(engine.stops == 1)
    player.control.advance(0.1)
    precondition(!first.isPlaying && !second.isPlaying && first.plays == 1 && second.plays == 1)
    precondition(player.events.isEmpty, "An ordinary stop must not emit an interruption")
}
// A bridge call queued before a lifecycle change can arrive after cleanup.
do {
    var failures: [String] = []
    for state in [UIApplication.State.inactive, .background, .active] {
        for recording in [true, false] {
            let (player, _, _) = fresh()
            UIApplication.shared.applicationState = state
            player.instrumentInterrupted = state == .active
            var rejected = false
            let reject: RCTPromiseRejectBlock = { _, _, _ in rejected = true }
            if recording { player.startTake("1", resolver: { _ in }, rejecter: reject) }
            else { player.playTake("song-1-1.m4a", resolver: { _ in }, rejecter: reject) }
            if !rejected || player.recorder != nil || player.player != nil ||
                player.reserved != nil || AVAudioSession.instance.activations != 0 {
                failures.append("\(state) recording=\(recording)")
            }
        }
    }
    let (player, _, _) = fresh()
    let session = AVAudioSession.instance
    var errors: [String] = []
    let reject: RCTPromiseRejectBlock = { code, _, _ in errors.append(code ?? "") }
    let unexpected: RCTPromiseResolveBlock = { _ in preconditionFailure() }
    session.active = true
    player.diskFull = true
    player.startTake("1", resolver: unexpected, rejecter: reject)
    if !session.active { failures.append("disk failure deactivated unrelated audio") }
    player.diskFull = false
    session.active = false
    session.isInputAvailable = false
    player.startTake("1", resolver: unexpected, rejecter: reject)
    precondition(player.reserved == nil && !session.active && player.recorder == nil)
    for file in ["missing.m4a", "broken.m4a"] {
        player.playTake(file, resolver: unexpected, rejecter: reject)
        if session.active || player.player != nil { failures.append(file) }
    }
    precondition(errors == ["RECORDING_FAILED", "RECORDING_FAILED", "PLAYBACK_FAILED", "PLAYBACK_FAILED"])
    precondition(failures.isEmpty, "Take lifecycle: \(failures)")
    player.playTake("song-1-1.m4a", resolver: { _ in }, rejecter: { _, _, _ in preconditionFailure() })
    precondition(session.active && player.player?.isPlaying == true)
    player.stopPlayback()
    precondition(!session.active)
    session.isInputAvailable = true
    player.startTake("1", resolver: { _ in }, rejecter: { _, _, _ in preconditionFailure() })
    precondition(session.active && player.recorder != nil && player.reserved != nil)
}
// Native microphone capture, bad indices and session-activation failures
// must never start, enqueue or claim a guitar voice.
do {
    let (player, first, second) = fresh()
    player.recorder = try! StreamingTake(url: URL(fileURLWithPath: "busy.m4a"))
    player.playGuitarString("first", index: 0)
    player.recorder = nil
    player.playGuitarString("first", index: -1)
    player.playGuitarString("first", index: 6)
    player.playGuitarString("missing", index: 0)
    precondition(AVAudioSession.instance.activations == 0)
    AVAudioSession.instance.deny = true
    player.playGuitarString("second", index: 0)
    player.control.advance(0.1)
    precondition(first.plays == 0 && second.plays == 0 && player.guitarStrings.isEmpty)
}
// A command already queued on the native bridge must not restart guitar
// playback after the app leaves the foreground, even before JS sees AppState.
do {
    let (player, first, _) = fresh()
    for state in [UIApplication.State.inactive, .background] {
        UIApplication.shared.applicationState = state
        player.playGuitarString("first", index: 0)
        player.control.advance(0.1)
        precondition(first.plays == 0 && player.guitarStrings.isEmpty)
        precondition(AVAudioSession.instance.activations == 0)
    }
    UIApplication.shared.applicationState = .active
    player.playGuitarString("first", index: 0)
    precondition(first.plays == 1)
}
''' + (r'''
// A foreground OS interruption must stop playback and notify JS only once at
// its beginning. Ending it permits a future explicit Play without starting one.
do {
    let (player, first, _) = fresh()
    player.playGuitarString("first", index: 0)
    player.handleInterruption(Notification(name: Notification.Name("interruption"), userInfo: [AVAudioSessionInterruptionTypeKey: UInt(1)]))
    precondition(player.events == ["playbackInterrupted"] && !first.isPlaying && player.captureStops == 1)
    player.playGuitarString("first", index: 0)
    player.control.advance(0.1)
    precondition(first.plays == 1 && player.guitarStrings.isEmpty)
    player.handleInterruption(Notification(name: Notification.Name("interruption"), userInfo: [AVAudioSessionInterruptionTypeKey: UInt(0)]))
    player.control.advance(0.1)
    precondition(first.plays == 1 && player.events == ["playbackInterrupted"] && player.captureStops == 1)
    player.playGuitarString("first", index: 0)
    precondition(first.plays == 2)
}
''' if interruption else "") + (r'''
// Apple does not guarantee an .ended event. Foreground restores permission
// only; an explicit new Play performs activation and may still be denied.
do {
    let (player, first, _) = fresh()
    player.playGuitarString("first", index: 0)
    player.handleInterruption(Notification(name: Notification.Name("interruption"), userInfo: [AVAudioSessionInterruptionTypeKey: UInt(1)]))
    UIApplication.shared.applicationState = .inactive
    player.handleForeground()
    precondition(player.instrumentInterrupted)
    UIApplication.shared.applicationState = .background
    player.handleForeground()
    player.playGuitarString("first", index: 0)
    precondition(player.instrumentInterrupted && first.plays == 1)
    UIApplication.shared.applicationState = .active
    player.handleForeground()
    player.control.advance(0.1)
    precondition(!player.instrumentInterrupted && first.plays == 1 && !first.isPlaying)
    precondition(AVAudioSession.instance.activations == 1 && !player.stringSessionActive)
    AVAudioSession.instance.deny = true
    player.playGuitarString("first", index: 0)
    precondition(first.plays == 1 && player.guitarStrings.isEmpty)
    AVAudioSession.instance.deny = false
    player.playGuitarString("first", index: 0)
    precondition(first.plays == 2 && AVAudioSession.instance.activations == 2)
}
// A delayed suspension-began notification after foreground must not latch
// playback off permanently either, and still must not activate/play anything.
do {
    let (player, first, _) = fresh()
    player.handleForeground()
    player.handleInterruption(Notification(name: Notification.Name("interruption"), userInfo: [AVAudioSessionInterruptionTypeKey: UInt(1), AVAudioSessionInterruptionWasSuspendedKey: true]))
    player.control.advance(0.1)
    precondition(!player.instrumentInterrupted && first.plays == 0)
    precondition(AVAudioSession.instance.activations == 0 && player.events == ["playbackInterrupted"])
    player.playGuitarString("first", index: 0)
    precondition(first.plays == 1)
}
''' if foreground else "") + r'''
do {
    let (player, _, _) = fresh()
    var ready = false
    player.prepareFingering("chord", wave: "AAAA", resolver: { ready = $0 as? Bool == true }, rejecter: { _, _, _ in fatalError("Preparation failed") })
    precondition(ready && player.preparedAlternates["chord"] != nil)
    player.playPreparedGuitar("chord")
    let first = player.cue!
    player.playPreparedGuitar("chord")
    let second = player.cue!
    precondition(AVAudioSession.instance.activations == 2, "Each fingering tap must reactivate the audio session")
    precondition(first !== second && first.plays == 1 && second.plays == 1)
    player.control.advance(0.005)
    player.playPreparedGuitar("chord")
    player.control.advance(0.1)
    precondition(player.cue === first && first.isPlaying && first.plays == 2 && !second.isPlaying)
    for index in 0..<33 {
        player.prepareFingering("note-\(index)", wave: "AAAA", resolver: { precondition($0 as? Bool == true) }, rejecter: { _, _, _ in fatalError("Preparation failed") })
    }
    player.prepareFingering("chord", wave: "", resolver: { ready = $0 as? Bool == true }, rejecter: { _, _, _ in fatalError("Cache lookup failed") })
    precondition(!ready && player.preparedStrings["chord"] == nil && player.preparedAlternates["chord"] == nil)
    player.stopPlayback()
    player.playPreparedGuitar("missing")
    precondition(player.cue == nil)
    player.prepareFingering("chord", wave: "AAAA", resolver: { ready = $0 as? Bool == true }, rejecter: { _, _, _ in fatalError("Rebuild failed") })
    player.playPreparedGuitar("chord")
    precondition(ready && player.cue?.plays == 1)
}
print("Production Swift performance checks passed: native score clock, 32 fast attacks, cancellation, short attacks, stale releases, retriggers, voice/click ownership and capture/session/foreground/interruption guards.")
print("Deterministic audio doubles only; no hardware playback or latency was measured.")
'''
    with tempfile.TemporaryDirectory(prefix="guitar-performance-", dir=os.environ.get("TMPDIR")) as directory:
        temporary = Path(directory)
        main_file = temporary / "main.swift"
        main_file.write_text(swift, encoding="utf-8")
        binary = temporary / "performance-check"
        environment = {**os.environ, "CLANG_MODULE_CACHE_PATH": str(temporary / "modules")}
        subprocess.run([compiler, "-module-cache-path", str(temporary / "modules"), str(main_file), "-o", str(binary)], check=True, env=environment)
        subprocess.run([str(binary)], check=True, env=environment)


if __name__ == "__main__":
    main()
