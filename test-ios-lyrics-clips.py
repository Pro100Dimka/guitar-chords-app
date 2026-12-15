"""Compile the production Music clip decoder on macOS and inspect real PCM output."""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def extract(source, marker):
    start = source.index(marker)
    opening = source.index("{", start)
    depth, end = 1, opening + 1
    while depth:
        depth += (source[end] == "{") - (source[end] == "}")
        end += 1
    return source[start:end].replace("private ", "").replace("@objc ", "")


def main():
    compiler = shutil.which("swiftc")
    if sys.platform != "darwin" or not compiler:
        raise SystemExit("Requires macOS, Swift and AVFoundation. No native clip checks ran.")
    root = Path(__file__).resolve().parent
    source = (root / "ios/LocalMusicPicker.swift").read_text(encoding="utf-8")
    probe = '''import Foundation
import AVFoundation
typealias RCTPromiseResolveBlock = (Any?) -> Void
typealias RCTPromiseRejectBlock = (String?, String?, Error?) -> Void
final class Probe: NSObject {
var current: Request?
var files: [String: URL] = [:]
var originals: [String: URL] = [:]
var analysisFiles: [String: URL] = [:]
var clips: [String: [URL]] = [:]
var invalidated = false
let preparations = OperationQueue()
'''
    for marker in ["  private final class Request", "  @objc func transcriptionClip(",
                   "  private static func makeTranscriptionClip(",
                   "  private static func trimFrames(",
                   "  private static func prepareAnalysisAudio(", "  private func fail(",
                   "  @objc func releaseSong("]:
        probe += extract(source, marker) + "\n"
    probe += "}\n" + r'''
let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: directory) }
let input = directory.appendingPathComponent("original.wav")
let format = AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 2)!
do {
  let file = try AVAudioFile(forWriting: input, settings: [
    AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 44100,
    AVNumberOfChannelsKey: 2, AVLinearPCMBitDepthKey: 16,
    AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
    AVLinearPCMIsNonInterleaved: false
  ], commonFormat: .pcmFormatFloat32, interleaved: false)
  let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4096)!
  var position = 0
  while position < 32 * 44100 {
    let count = min(4096, 32 * 44100 - position)
    buffer.frameLength = AVAudioFrameCount(count)
    for i in 0..<count {
      let time = Double(position + i) / 44100
      let frequency = time < 15 ? 440.0 : 660.0
      let value = Float(sin(time * frequency * 2 * Double.pi))
      buffer.floatChannelData![0][i] = value * 0.3
      buffer.floatChannelData![1][i] = value * 0.2
    }
    try file.write(from: buffer)
    position += count
  }
}
let original = try Data(contentsOf: input)
let analysisURL = directory.appendingPathComponent("analysis.caf")
try Probe.prepareAnalysisAudio(input, output: analysisURL, request: Probe.Request({ _ in }, { _, _, _ in }))
do {
  let source = try AVAudioFile(forReading: input, commonFormat: .pcmFormatFloat32, interleaved: false)
  let copy = try AVAudioFile(forReading: analysisURL, commonFormat: .pcmFormatFloat32, interleaved: false)
  precondition(copy.length == source.length && copy.processingFormat.sampleRate == 44100)
  precondition(copy.processingFormat.channelCount == 2)
  let sourceBuffer = AVAudioPCMBuffer(pcmFormat: source.processingFormat, frameCapacity: 4096)!
  let copyBuffer = AVAudioPCMBuffer(pcmFormat: copy.processingFormat, frameCapacity: 4096)!
  while source.framePosition < source.length {
    try source.read(into: sourceBuffer)
    try copy.read(into: copyBuffer)
    precondition(sourceBuffer.frameLength == copyBuffer.frameLength)
    for channel in 0..<2 {
      for frame in 0..<Int(sourceBuffer.frameLength) {
        precondition(sourceBuffer.floatChannelData![channel][frame] == copyBuffer.floatChannelData![channel][frame])
      }
    }
  }
}
var outputs: [URL] = []
for start in [0.0, 15.0] {
  let output = directory.appendingPathComponent("clip-\(start).wav")
  let request = Probe.Request({ _ in }, { _, _, _ in })
  try Probe.makeTranscriptionClip(input, output: output, start: start, request: request)
  let file = try AVAudioFile(forReading: output)
  precondition(file.processingFormat.sampleRate == 16000)
  precondition(file.processingFormat.channelCount == 1)
  // AVAssetReader's 44.1-to-16 kHz converter can trim a few priming frames
  // (239994 observed for this fixture). Bound the difference to one millisecond.
  precondition((239984...240000).contains(Int(file.length)), "start=\(start), PCM frames=\(file.length), expected about 240000")
  let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))!
  try file.read(into: buffer)
  let samples = buffer.floatChannelData![0]
  var crossings = 0
  for i in 1..<Int(buffer.frameLength) { if (samples[i] > 0) != (samples[i-1] > 0) { crossings += 1 } }
  let measured = Double(crossings) / (2 * Double(buffer.frameLength) / 16000)
  precondition(abs(measured - (start == 0 ? 440 : 660)) < 2)
  print("Music clip start=\(start), frames=\(file.length), measured Hz=\(measured)")
  outputs.append(output)
}
let stopped = Probe.Request({ _ in }, { _, _, _ in })
stopped.stop()
do {
  try Probe.makeTranscriptionClip(input, output: directory.appendingPathComponent("cancelled.wav"), start: 0, request: stopped)
  fatalError("Cancelled request wrote audio")
} catch { precondition((error as NSError).domain == "Cancelled") }
let probe = Probe()
var rejection: String?
probe.transcriptionClip("unowned", start: 0, resolver: { _ in fatalError("Unowned selection exported") }, rejecter: { code, _, _ in rejection = code })
precondition(rejection == "MusicSongUnavailable")
let owned = directory.appendingPathComponent("exported.m4a")
try Data([1, 2, 3]).write(to: owned)
probe.files["owned"] = owned
probe.originals["owned"] = input
probe.clips["owned"] = outputs
probe.analysisFiles["owned"] = analysisURL
probe.releaseSong("owned")
precondition(!FileManager.default.fileExists(atPath: owned.path))
precondition(!FileManager.default.fileExists(atPath: analysisURL.path))
precondition(outputs.allSatisfy { !FileManager.default.fileExists(atPath: $0.path) })
let localCopy = directory.appendingPathComponent("local-copy.wav")
try FileManager.default.copyItem(at: input, to: localCopy)
probe.files["fallback"] = localCopy
probe.originals["fallback"] = directory.appendingPathComponent("unreadable-original.wav")
var fallbackClip: URL?
var fallbackError: String?
probe.transcriptionClip("fallback", start: 16, resolver: { value in
  if let value = value as? String { fallbackClip = URL(string: value) }
}, rejecter: { code, _, _ in fallbackError = code })
let deadline = Date().addingTimeInterval(10)
while fallbackClip == nil && fallbackError == nil && Date() < deadline {
  _ = RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
}
precondition(fallbackError == nil && fallbackClip != nil)
let fallbackPCM = try AVAudioFile(forReading: fallbackClip!)
precondition((239984...240000).contains(Int(fallbackPCM.length)))
probe.releaseSong("fallback")
precondition(!FileManager.default.fileExists(atPath: fallbackClip!.path))
let preserved = try Data(contentsOf: input)
precondition(preserved == original)
print("Music PCM clips: original audio preserved; 16 kHz mono, timestamps, cancellation and owned cleanup passed")
'''
    with tempfile.TemporaryDirectory(prefix="freetune-lyrics-clips-") as temporary:
        path = Path(temporary)
        swift = path / "Clips.swift"
        swift.write_text(probe, encoding="utf-8")
        # The Music decoder shares MP3 alignment with the mobile Rust engine.
        # Link that exact implementation even when the fixture is PCM.
        library = path / "libstems.a"
        subprocess.run(["rustc", "--edition=2021", "--crate-type", "staticlib",
                        str(root / "scripts/stems/core.rs"), "-o", str(library)], check=True)
        subprocess.run([compiler, "-swift-version", "5", "-import-objc-header",
                        str(root / "ios/StemEngine.h"), str(swift), str(library),
                        "-o", str(path / "checks")], check=True)
        subprocess.run([str(path / "checks")], check=True, timeout=60)


if __name__ == "__main__":
    main()
