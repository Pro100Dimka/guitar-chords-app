"""Run the production iOS PCM reader against exact and partial CAF blocks on macOS."""
from pathlib import Path
import subprocess
import sys
import tempfile


def fixture():
    source = (Path(__file__).parent / "ios/OfflineChordAnalysis.swift").read_text("utf8")
    start = source.index("  private static func prepareStereo(")
    end = source.index("  private static func scoreCache(", start)
    reader = source[start:end].replace("private static func", "static func", 1)
    return r"""
import AVFoundation
import AudioToolbox
import Darwin
import Foundation

final class ChordAnalysisSession {
  var progress = 0
  var blocks = 0
  func check() throws { blocks += 1 }
  func trace(_ stage: String) { print(stage) }
  func report(_ value: Int) {
    precondition(value >= progress && value <= 5)
    progress = value
  }
}
enum Probe {
  static func error(_ code: String) -> NSError { NSError(domain: code, code: 1) }
""" + reader + r"""
}
let dir = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
// The phone capture finished with 640 stereo frames after the full blocks.
for (channels, count, rate) in [(1, 49152, 44100), (2, 49153, 48000),
                                 (2, 49151, 44100), (2, 49152 + 640, 44100)] {
  let input = dir.appendingPathComponent("fixture-\(count).caf")
  let output = dir.appendingPathComponent("mix-\(count).f32")
  let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(rate),
                             channels: AVAudioChannelCount(channels), interleaved: true)!
  let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count))!
  pcm.frameLength = AVAudioFrameCount(count)
  let samples = pcm.floatChannelData![0]
  var expected = [Float]()
  for i in 0..<count {
    let left = Float(i % 97) / 128
    let right = channels == 1 ? left : -Float(i % 61 + 1) / 128
    samples[i*channels] = left
    if channels == 2 { samples[i*channels+1] = right }
    expected.append(left)
    expected.append(right)
  }
  do {
    let file = try AVAudioFile(forWriting: input, settings: format.settings,
                               commonFormat: .pcmFormatFloat32, interleaved: true)
    try file.write(from: pcm)
  }
  let session = ChordAnalysisSession()
  let decodedRate = try Probe.prepareStereo(input, output, session: session)
  let data = try Data(contentsOf: output)
  precondition(decodedRate == Int32(rate) && session.progress == 5)
  precondition(session.blocks == (count + 4095) / 4096, "Extra read at EOF")
  precondition(data == expected.withUnsafeBytes { Data($0) })
}
"""


if __name__ == "__main__":
    if sys.platform != "darwin":
        raise SystemExit("Requires Apple AudioToolbox and Swift on macOS.")
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "main.swift"
        script.write_text(fixture(), encoding="utf8")
        subprocess.run(["xcrun", "swift", script, tmp], check=True, timeout=90)
