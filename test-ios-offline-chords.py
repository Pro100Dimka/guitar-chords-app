"""Exercise production Swift decoding and the shared Rust chord core on macOS."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile


if sys.platform != "darwin":
    raise SystemExit("Requires macOS, Swift and AVFoundation. No iOS checks ran.")

root = Path(__file__).resolve().parent
source = (root / "ios/OfflineChordAnalysis.swift").read_text(encoding="utf-8")
source = (source.replace("import React", "").replace(", RCTBridgeModule", "")
          .replace("@objc(OfflineChordAnalysis)", "").replace("@objc ", "")
          .replace("private ", ""))
fixture = r'''
import AVFoundation
import Foundation
typealias RCTPromiseResolveBlock = (Any?) -> Void
typealias RCTPromiseRejectBlock = (String?, String?, Error?) -> Void
final class RCTBridge {
  func enqueueJSCall(_ name: String, args: [Any]) {}
}
final class RCTCallableJSModules {
  func invokeModule(_ module: String, method: String, withArgs: [Any]) {}
}

// The macOS host has no embedded iOS Python runtime. Verify the actual
// decoded mix at the engine boundary and retain the Rust ABI checks below.
func FTAnalyzeStems(_ folder: String, _ rate: Int32, _ progress: (Int32) -> Bool) -> String? {
  let file = URL(fileURLWithPath: folder).appendingPathComponent("mix.f32")
  guard let data = try? Data(contentsOf: file), rate == 44100,
        let handle = freetune_chords_new() else { return nil }
  defer { freetune_chords_free(handle) }
  precondition(data.count % 8 == 0 && abs(Double(data.count / 8) / Double(rate) - 16) < 0.1)
  let stream = ChordPCMStream(rate: Double(rate)) { samples, count in
    precondition(freetune_chords_push(handle, samples, UInt(count)) == 0)
  }
  do {
    try data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
      let pcm = raw.bindMemory(to: Float.self)
      var left = 0.0, right = 0.0
      for i in stride(from: 0, to: pcm.count, by: 2) {
        let a = Double(pcm[i]), b = Double(pcm[i+1])
        left += a*a
        right += b*b
        try stream.append((a+b)*16384)
      }
      precondition(left > 0 && abs(sqrt(right/left) - 0.8) < 0.05)
    }
    try stream.finish()
    guard progress(80), let raw = freetune_chords_finish(handle) else { return nil }
    defer { freetune_fingerprint_free(raw) }
    var result = try JSONSerialization.jsonObject(with: Data(String(cString: raw).utf8)) as! [String: Any]
    // Only the transport envelope is simulated. All notes come from Rust.
    result["stemScore"] = ["hostProbe": true]
    return String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self)
  } catch { return nil }
}

func writeAudio(_ url: URL, aac: Bool, seconds: Double = 16) throws {
  let rate = 44100.0
  let settings: [String: Any] = aac ? [
    AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: rate,
    AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 128000
  ] : [
    AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: rate,
    AVNumberOfChannelsKey: 2, AVLinearPCMBitDepthKey: 16,
    AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false
  ]
  let file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
  let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)!
  let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4096)!
  let chords: [[Double]] = [[130.8128,164.8138,195.9977], [97.9989,123.4708,146.8324],
                           [110,130.8128,164.8138], [87.3071,110,130.8128]]
  var offset = 0
  while offset < Int(seconds * rate) {
    let count = min(4096, Int(seconds * rate) - offset)
    buffer.frameLength = AVAudioFrameCount(count)
    for frame in 0..<count {
      let time = Double(offset + frame) / rate
      let notes = chords[min(3, Int(time / 4))]
      let wave = notes.reduce(0.0) { $0 + sin(2 * .pi * $1 * time) * 0.15 + sin(4 * .pi * $1 * time) * 0.04 }
      buffer.floatChannelData![0][frame] = Float(wave)
      buffer.floatChannelData![1][frame] = Float(wave * 0.8)
    }
    try file.write(from: buffer)
    offset += count
  }
}

func analyze(_ module: OfflineChordAnalysis, _ url: String) -> (Any?, String?) {
  let done = DispatchSemaphore(value: 0)
  var result: Any?
  var code: String?
  module.control.async {
    module.analyzeFile(url, resolver: { result = $0; done.signal() }, rejecter: { value, _, _ in code = value; done.signal() })
  }
  precondition(done.wait(timeout: .now() + 60) == .success, "Analysis did not settle for \(url)")
  return (result, code)
}

func resampleInput(rate: Double, input: [Double], chunks: [Int] = [4096]) throws -> [Int16] {
  var output = [Int16]()
  var batches = [Int]()
  let stream = ChordPCMStream(rate: rate) { samples, count in
    precondition((1...4096).contains(count))
    batches.append(count)
    output.append(contentsOf: samples.prefix(count))
  }
  var offset = 0
  var chunk = 0
  while offset < input.count {
    let end = min(input.count, offset + chunks[chunk % chunks.count])
    for frame in offset..<end { try stream.append(input[frame]) }
    offset = end
    chunk += 1
  }
  try stream.finish()
  precondition(output.count == Int(Double(input.count) * 16000 / rate))
  precondition(stream.outputFrames == Int64(output.count))
  precondition(batches.dropLast().allSatisfy { $0 == 4096 })
  return output
}

func middleRms(_ samples: [Int16]) -> Double {
  // Exclude filter boundaries; these fixtures contain 0.25 s of audio.
  var energy = 0.0
  for index in 400..<(samples.count - 400) {
    let value = Double(samples[index])
    energy += value * value
  }
  return sqrt(energy / Double(samples.count - 800))
}

func checkInputResampling() throws {
  for rate in [8000.0, 16000, 22050, 44100, 48000, 96000, 192000, 384000,
               44100.25, 15999.5, 16000.5, 383999.75] {
    let input = (0..<(Int(rate / 40) + 7)).map { sin(2 * .pi * 440 * Double($0) / rate) * 12000 }
    let output = try resampleInput(rate: rate, input: input)
    precondition(output.max()! > 10000)
  }
  for rate in [8000.0, 44100, 48000, 44100.25] {
    let input = (0..<(Int(rate / 3) + 7)).map { Double(($0 * 7919 + 12345) % 50021 - 25010) }
    let whole = try resampleInput(rate: rate, input: input, chunks: [input.count])
    let chunks = try resampleInput(rate: rate, input: input, chunks: [1, 17, 4096, 3, 97])
    precondition(whole == chunks, "Input chunk boundaries changed PCM at \(rate) Hz")
  }
  for rate in [44100.0, 48000, 96000] {
    for frequency in [14000.0, 15000, 18000] {
      let input = (0..<Int(rate / 4)).map { sin(2 * .pi * frequency * Double($0) / rate) * 12000 }
      let output = try resampleInput(rate: rate, input: input)
      precondition(middleRms(output) < 2, "\(frequency) Hz source leaked an alias at source rate \(rate)")
    }
    for frequency in [3000.0, 7000] {
      let input = (0..<Int(rate / 4)).map { sin(2 * .pi * frequency * Double($0) / rate) * 12000 }
      let output = try resampleInput(rate: rate, input: input)
      let gain = middleRms(output) / (12000 / sqrt(2))
      precondition(abs(gain - 1) < 0.002, "Passband amplitude changed at \(frequency) Hz/\(rate)")
    }
  }
  let integers = (0..<10017).map { Double(($0 * 7919) % 65536 - 32768) }
  let identity = try resampleInput(rate: 16000, input: integers, chunks: [1, 4096, 7])
  precondition(identity.indices.allSatisfy { identity[$0] == Int16(integers[$0]) })
  let ties = try resampleInput(rate: 16000, input: [-0.5, 0.5, -32768.8, 32767.8])
  precondition(ties == [-1, 1, -32768, 32767])
  for rate in [8000.0, 44100, 48000, 384000, 44100.25] {
    let length = Int(rate / 50)
    for position in [0, length / 2 + 1, length - 1] {
      var input = [Double](repeating: 0, count: length)
      input[position] = 12000
      let output = try resampleInput(rate: rate, input: input, chunks: [37, 4096, 1])
      let peak = output.indices.max { abs(Int(output[$0])) < abs(Int(output[$1])) }!
      let expected = min(output.count - 1, Int((Double(position) * 16000 / rate).rounded()))
      precondition(output[peak] != 0 && abs(peak - expected) <= 1,
                   "Impulse timing moved at \(rate) Hz: expected \(expected), found \(peak)")
    }
  }
  var completedFrames = 0
  let closed = ChordPCMStream(rate: 16000) { _, count in completedFrames += count }
  try closed.append(1)
  try closed.finish()
  try closed.finish()
  precondition(completedFrames == 1 && closed.outputFrames == 1)
  do { try closed.append(0); fatalError("Closed input stream accepted more audio") }
  catch { precondition((error as NSError).domain == "AudioAnalysisFailed") }
  // The harness exposes private fields; this checks the counter boundary only,
  // without claiming a 900 s throughput measurement on the CI host.
  for rate in [8000.0, 44100.25, 384000] {
    let limited = ChordPCMStream(rate: rate) { _, _ in fatalError("Overlong sample was emitted") }
    limited.sourceFrames = Int64((rate * 900).rounded(.down))
    do { try limited.append(0); fatalError("Input exceeded the 900 s limit") }
    catch { precondition((error as NSError).domain == "AudioTooLong") }
  }
}
'''
checks = r'''
let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let module = OfflineChordAnalysis()
for aac in [false, true] {
  let file = directory.appendingPathComponent(aac ? "progression.m4a" : "progression.wav")
  try writeAudio(file, aac: aac)
  let (value, code) = analyze(module, file.absoluteString)
  precondition(code == nil, "Decode failed: \(code ?? "unknown")")
  let result = value as! [String: Any]
  precondition(result["engine"] as? String == "chroma-v2", "Stale chord core linked")
  let duration = result["duration"] as! Double
  precondition(abs(duration - 16) < 0.1)
  precondition((result["elapsedMs"] as! Double) > 0)
  let segments = result["segments"] as! [[String: Any]]
  precondition(!segments.isEmpty && abs((segments.last!["end"] as! Double) - duration) < 0.1)
  precondition(segments.contains { ($0["chord"] as? String) != "N" })
  // This checks the actual Swift -> Rust -> JSON contract for both codecs. It
  // makes no claim about note-transcription accuracy or a detected playing style.
  precondition(result["noteEventsVersion"] as? Int == 1, "Missing/stale note-event schema")
  precondition(result["noteEventsLimit"] as? Int == 24000)
  precondition(result["noteEventsTruncated"] as? Bool == false, "Short fixture was unexpectedly truncated")
  let coverageEnd = result["noteEventsCoverageEnd"] as! Double
  precondition(coverageEnd.isFinite && coverageEnd == duration, "Complete note coverage differs from serialized duration")
  let notes = result["noteEvents"] as! [[String: Any]]
  precondition(!notes.isEmpty && notes.count <= 24000, "Expected bounded note events from the multi-tone fixture")
  var previous: (start: Double, midi: Int, end: Double)?
  var endByPitch: [Int: Double] = [:]
  for note in notes {
    let start = note["start"] as! Double, end = note["end"] as! Double
    let midi = note["midi"] as! Int
    let noteEvidence = note["noteEvidence"] as! Double
    let onsetEvidence = note["onsetEvidence"] as! Double
    precondition(start.isFinite && end.isFinite && start >= 0 && end > start && end <= duration)
    precondition((21...108).contains(midi))
    precondition(noteEvidence.isFinite && (0...1).contains(noteEvidence))
    precondition(onsetEvidence.isFinite && (0...1).contains(onsetEvidence))
    if let previous = previous {
      precondition(start > previous.start || (start == previous.start &&
        (midi > previous.midi || (midi == previous.midi && end >= previous.end))),
        "Note events are not sorted by start, MIDI and end")
    }
    if let priorEnd = endByPitch[midi] {
      precondition(start >= priorEnd, "Repeated notes of the same MIDI pitch overlap")
    }
    endByPitch[midi] = end
    previous = (start, midi, end)
  }
}
precondition(analyze(module, "https://example.com/song.mp3").1 == "FileUnavailable")
let short = directory.appendingPathComponent("short.wav")
try writeAudio(short, aac: false, seconds: 0.25)
precondition(analyze(module, short.absoluteString).1 == "AudioTooShort")
let done = DispatchSemaphore(value: 0), cancelled = DispatchSemaphore(value: 0)
module.control.async {
  module.analyzeFile(directory.appendingPathComponent("progression.wav").absoluteString,
    resolver: { _ in fatalError("Cancelled result was published") },
    rejecter: { code, _, _ in precondition(code == "Cancelled"); done.signal() })
  module.analyzeFile(short.absoluteString, resolver: { _ in fatalError("Concurrent job accepted") },
    rejecter: { code, _, _ in precondition(code == "Busy") })
  module.cancel({ _ in cancelled.signal() }, rejecter: { _, _, _ in fatalError("Cancellation failed") })
}
precondition(cancelled.wait(timeout: .now() + 2) == .success)
precondition(done.wait(timeout: .now() + 2) == .success)
precondition(analyze(module, short.absoluteString).1 == "AudioTooShort", "Cancelled job blocks retry")

// A provider that ignores cancellation may keep its worker; its logical session must settle.
let blocked = ChordAnalysisSession(progress: { _ in })
blocked.didStart()
let detached = DispatchSemaphore(value: 0)
DispatchQueue.global().async {
  do { _ = try blocked.awaitResult(); fatalError("Cancelled provider published") }
  catch { precondition((error as NSError).domain == "Cancelled"); detached.signal() }
}
blocked.stop()
precondition(detached.wait(timeout: .now() + 1) == .success)
blocked.complete(["late": true], error: nil)
do { try blocked.check(); fatalError("Late completion revived a session") }
catch { precondition((error as NSError).domain == "Cancelled") }

try checkInputResampling()
print("Production Swift offline analysis passed: real stereo WAV/AAC decode and Rust core, full timeline, URI/short-file errors, Busy, cancellation, blocked-provider detachment, retry; integer/noninteger sample rates, exact durations, chunk invariance, alias rejection, passband gain, 16 kHz identity, boundary impulses and input limits.")
'''

subprocess.run(["cargo", "build", "--release", "--locked", "--lib", "--features", "offline-chords", "--manifest-path",
                str(root / "android/song-fingerprint/Cargo.toml")], check=True)
target = Path(os.environ.get("CARGO_TARGET_DIR", root / "android/song-fingerprint/target"))
with tempfile.TemporaryDirectory(prefix="freetune-chords-") as directory:
    temporary = Path(directory)
    adapter = (root / "__tests__/native/ChordPCMStream.swift").read_text(encoding="utf-8")
    (temporary / "Probe.swift").write_text(
        fixture + adapter.replace("private ", "") + source + checks, encoding="utf-8")
    header = temporary / "Rust.h"
    header.write_text("""#include <stdint.h>
void *freetune_chords_new(void);
int32_t freetune_chords_push(void *, const int16_t *, uintptr_t);
char *freetune_chords_finish(void *);
void freetune_chords_free(void *);
void freetune_fingerprint_free(char *);
""", encoding="utf-8")
    subprocess.run(["swiftc", "-O", str(temporary / "Probe.swift"), "-import-objc-header",
                    str(header),
                    str(target / "release/libfreetune_song_fingerprint.a"),
                    "-o", str(temporary / "probe")], check=True)
    subprocess.run([str(temporary / "probe"), directory], check=True, timeout=120)
