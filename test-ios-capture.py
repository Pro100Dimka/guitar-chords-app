"""Exercise production Swift capture methods against deterministic route fixtures."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


def method(source, name, prefix=""):
    start = source.index(f"    {prefix}func {name}(")
    opening = source.index("{", start)
    end, depth = opening + 1, 1
    while depth:
        depth += (source[end] == "{") - (source[end] == "}")
        end += 1
    return source[start:end].replace("AVAudioSession", "CaptureSession").replace("AVAudioEngine", "CaptureEngine").replace("AVAudioFrameCount", "UInt32")


def main():
    compiler = shutil.which("swiftc")
    if not compiler:
        raise SystemExit("Requires Swift. No capture checks ran.")
    source = (Path(__file__).resolve().parent / "ios/MicrophoneStreamModule.swift").read_text(encoding="utf-8")
    fixture = r'''
import Foundation
#if canImport(AVFoundation)
import AVFoundation
#else
struct AVAudioPCMBuffer {
    let floatChannelData: UnsafePointer<UnsafeMutablePointer<Float>>?
    let frameLength: UInt32
    let format: CaptureFormat
}
#endif
struct CaptureFormat { let sampleRate: Double; let channelCount: UInt32 }
enum Route {
    static let valid = CaptureFormat(sampleRate: 48000, channelCount: 1)
    static var hardware = valid, tap = valid
    static var available = true, active = false, failActivation = false, failStart = false
    static var taps = 0, removals = 0, starts = 0
    static var failCategory = false
    static func reset() {
        hardware = valid; tap = valid; available = true; active = false
        failActivation = false; failStart = false; taps = 0; removals = 0; starts = 0
        try! CaptureSession.shared.setAllowHapticsAndSystemSoundsDuringRecording(false)
    }
}
final class CaptureSession {
    enum Category { case playAndRecord }
    enum Mode { case `default` }
    struct Options: OptionSet {
        let rawValue: Int
        static let defaultToSpeaker = Options(rawValue: 1)
        static let notifyOthersOnDeactivation = Options(rawValue: 2)
        static let allowBluetoothA2DP = Options(rawValue: 4)
    }
    static let shared = CaptureSession()
    static func sharedInstance() -> CaptureSession { shared }
    var isInputAvailable: Bool { Route.available }
    private(set) var allowHapticsAndSystemSoundsDuringRecording = false
    func setAllowHapticsAndSystemSoundsDuringRecording(_ allowed: Bool) throws {
        allowHapticsAndSystemSoundsDuringRecording = allowed
    }
    func setCategory(_ category: Category, mode: Mode, options: Options) throws {
        if Route.failCategory { throw NSError(domain: "category", code: 1) }
    }
    func setActive(_ active: Bool, options: Options = []) throws {
        if active && Route.failActivation { Route.active = true; throw NSError(domain: "route", code: 1) }
        Route.active = active
    }
}
final class CaptureInput {
    var installed = false
    var callback: ((AVAudioPCMBuffer, Any?) -> Void)?
    func inputFormat(forBus bus: Int) -> CaptureFormat { Route.hardware }
    func outputFormat(forBus bus: Int) -> CaptureFormat { Route.tap }
    func installTap(onBus: Int, bufferSize: UInt32, format: CaptureFormat,
                    block: @escaping (AVAudioPCMBuffer, Any?) -> Void) {
        precondition(!installed); installed = true; Route.taps += 1
        callback = block
    }
    func removeTap(onBus: Int) {
        precondition(installed, "Removed a tap that was never installed")
        installed = false; Route.removals += 1
        callback = nil
    }
}
final class CaptureEngine {
    let inputNode = CaptureInput()
    func start() throws {
        if Route.failStart { throw NSError(domain: "engine", code: 1) }
        Route.starts += 1
    }
    func stop() {}
}
class Emitter {
    var invalidated = false
    func invalidate() { invalidated = true }
}
final class CaptureProbe: Emitter {
    static let BUF_PER_SEC = 15
    var sampleRate = 44100.0
    var audioEngine: CaptureEngine?, inputNode: CaptureInput?
    var isRecording = false, tapInstalled = false
    private var captureSessionRequested = false
    private var captureGeneration: UInt64 = 0
    private var captureInvalidated = false
    private var restoreRecordingHaptics = false
    let processingLock = NSLock()
    let targetNotes: [Int] = []
    func resetPitch() {}
    func estimatePitch(_ samples: UnsafeBufferPointer<Float>, sampleRate: Double) -> Float { 0 }
    func smoothPitch(_ pitch: Float) -> Float { pitch }
    func frequencyToNoteData(_ pitch: Float) -> [String: Any] { [:] }
    var events = 0
    func sendEvent(_ name: String, body: [String: Any]) { events += 1 }
'''
    fixture += "typealias RCTPromiseResolveBlock = (Any?) -> Void\ntypealias RCTPromiseRejectBlock = (String?, String?, Error?) -> Void\n"
    fixture += method(source, "invalidate", "override ") + "\n"
    fixture += method(source, "startRecording") + "\n" + method(source, "stopRecording") + "\n" + method(source, "restartRecording") + "\n}\n"
    fixture += r'''
func assertStopped(_ probe: CaptureProbe) {
    precondition(!probe.isRecording && probe.audioEngine == nil && probe.inputNode == nil)
    precondition(!probe.tapInstalled && !Route.active)
}
func deliver(_ callback: (AVAudioPCMBuffer, Any?) -> Void) {
#if canImport(AVFoundation)
    let format = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1)!
    let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1)!
    buffer.frameLength = 1
    buffer.floatChannelData![0][0] = 0
    callback(buffer, nil)
#else
    var sample: Float = 0
    withUnsafeMutablePointer(to: &sample) { pointer in
        var channel = pointer
        withUnsafePointer(to: &channel) {
            callback(AVAudioPCMBuffer(floatChannelData: $0, frameLength: 1, format: Route.valid), nil)
        }
    }
#endif
}
Route.reset()
let cycle = CaptureProbe()
cycle.startRecording()
let oldTap = cycle.inputNode!.callback!
deliver(oldTap)
precondition(cycle.events == 1)
cycle.restartRecording({ _ in }, rejecter: { _, _, _ in preconditionFailure() })
let newTap = cycle.inputNode!.callback!
deliver(oldTap)
let stale = cycle.events - 1
deliver(newTap)
let beforeInvalidation = cycle.events
cycle.invalidate()
deliver(newTap)
let late = cycle.events - beforeInvalidation
if stale != 0 || late != 0 || Route.active || cycle.isRecording {
    print("Stale after restart:", stale, "after invalidation:", late, "session active:", Route.active, "recording:", cycle.isRecording)
    exit(1)
}
precondition(beforeInvalidation == 2 && cycle.invalidated && Route.removals == 2)
assertStopped(cycle)
cycle.startRecording()
cycle.restartRecording({ precondition(($0 as? Bool) == false) }, rejecter: { _, _, _ in preconditionFailure() })
precondition(Route.starts == 2)
assertStopped(cycle)
print("Capture callbacks passed: retired taps ignored, live tap delivered, invalidation released input and blocked restart.")
// Another module can own the shared session before startup or after cleanup.
Route.reset()
let idle = CaptureProbe()
Route.active = true
idle.stopRecording()
precondition(Route.active, "Idle tuner deactivated another module's session")
Route.failCategory = true
idle.startRecording()
precondition(Route.active && !idle.isRecording && Route.taps == 0)
Route.failCategory = false
idle.startRecording()
idle.stopRecording()
assertStopped(idle)
Route.active = true
idle.stopRecording()
precondition(Route.active, "Duplicate stop deactivated another module's session")
for scenario in 0..<7 {
    Route.reset()
    switch scenario {
    case 0: Route.available = false
    case 1: Route.hardware = CaptureFormat(sampleRate: 0, channelCount: 1)
    case 2: Route.hardware = CaptureFormat(sampleRate: 48000, channelCount: 0)
    case 3: Route.tap = CaptureFormat(sampleRate: 0, channelCount: 1)
    case 4: Route.tap = CaptureFormat(sampleRate: 48000, channelCount: 0)
    case 5: Route.hardware = CaptureFormat(sampleRate: .nan, channelCount: 1)
    default: Route.tap = CaptureFormat(sampleRate: .infinity, channelCount: 1)
    }
    let probe = CaptureProbe()
    probe.startRecording()
    precondition(Route.taps == 0 && Route.removals == 0 && Route.starts == 0,
                 "Unavailable route installed an input tap: (scenario)")
    assertStopped(probe)
    Route.available = true; Route.hardware = Route.valid; Route.tap = Route.valid
    probe.startRecording()
    precondition(probe.isRecording && Route.taps == 1 && Route.starts == 1)
    probe.startRecording()
    precondition(Route.taps == 1, "Repeated start installed a second tap")
    probe.stopRecording(); probe.stopRecording()
    precondition(Route.removals == 1)
    assertStopped(probe)
}
for activation in [true, false] {
    Route.reset(); Route.failActivation = activation; Route.failStart = !activation
    let probe = CaptureProbe()
    probe.startRecording()
    assertStopped(probe)
    Route.active = true
    probe.stopRecording()
    precondition(Route.active, "Failed capture deactivated a later session twice")
    Route.active = false
    precondition(Route.removals == (activation ? 0 : 1))
    Route.failActivation = false; Route.failStart = false
    probe.startRecording()
    precondition(probe.isRecording)
    probe.stopRecording(); assertStopped(probe)
}
Route.reset()
let recovery = CaptureProbe()
recovery.startRecording()
precondition(CaptureSession.shared.allowHapticsAndSystemSoundsDuringRecording)
recovery.restartRecording({ precondition(($0 as? Bool) == true) }, rejecter: { _, _, _ in preconditionFailure() })
precondition(Route.removals == 1 && Route.taps == 2 && Route.starts == 2)
Route.available = false
recovery.restartRecording({ precondition(($0 as? Bool) == false) }, rejecter: { _, _, _ in preconditionFailure() })
assertStopped(recovery)
precondition(!CaptureSession.shared.allowHapticsAndSystemSoundsDuringRecording)
print("Production Swift capture methods passed unavailable/invalid routes, acknowledged recovery, repeated start/stop, activation failure and engine failure using route fixtures.")
print("No physical microphone, full iOS app or real AVAudioSession integration was tested.")
'''
    with tempfile.TemporaryDirectory(prefix="guitar-capture-", dir=os.environ.get("TMPDIR")) as directory:
        temporary = Path(directory)
        swift = temporary / "main.swift"
        swift.write_text(fixture, encoding="utf-8")
        binary = temporary / "capture-check"
        environment = {**os.environ, "CLANG_MODULE_CACHE_PATH": str(temporary / "modules")}
        subprocess.run([compiler, "-O", "-module-cache-path", str(temporary / "modules"), str(swift), "-o", str(binary)], check=True, env=environment)
        subprocess.run([str(binary)], check=True, env=environment)


if __name__ == "__main__":
    main()
