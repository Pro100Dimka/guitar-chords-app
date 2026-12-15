// Host-only reference adapter for the 16 kHz Rust chord ABI, from c1a1d2c^.
// The app passes stereo float PCM to the stem engine instead.
final class ChordPCMStream {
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
