import AVFoundation
import Accelerate
// ios/MicrophoneStream.swift
import Foundation
import UIKit
import React

@objc(MicrophoneStream)
class MicrophoneStream: RCTEventEmitter {

    @objc func setKeepAwake(_ enabled: Bool) {
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = enabled
        }
    }

    static let BUF_PER_SEC = 15
    private var sampleRate: Double = 44100.0

    private var audioEngine: AVAudioEngine?
    private var inputNode: AVAudioInputNode?
    private var isRecording = false
    private var captureSessionRequested = false
    private var captureGeneration: UInt64 = 0
    private var captureInvalidated = false
    private var tapInstalled = false
    private var restoreRecordingHaptics = false

    private var pitchHistory: [Float] = []
    private var harmonicCandidate = 0.0
    private var harmonicFrames = 0
    private var previousRms = 0.0
    private var pendingPitch: Float = 0
    private var missingFrames = 0
    private var targetNotes: [NoteSpec] = []
    private let processingLock = NSLock()

    @objc
    class NoteSpec: NSObject {
        let name: String
        let octave: Int
        let refFreq: Double
        let thickness: Double?
        let baseColor: [Double]?

        init(name: String, octave: Int, refFreq: Double, thickness: Double?, baseColor: [Double]?) {
            self.name = name
            self.octave = octave
            self.refFreq = refFreq
            self.thickness = thickness
            self.baseColor = baseColor
        }
    }

    // MARK: - JS Methods

    @objc
    func setTargetNotes(_ notes: [NSDictionary]) {
        var list: [NoteSpec] = []
        for obj in notes {
            guard let name = obj["name"] as? String,
                let octave = obj["octave"] as? Int
            else { continue }
            let thickness = obj["thickness"] as? Double
            let baseColor = obj["baseColor"] as? [Double]

            let midi: Int
            switch name {
            case "C": midi = 0
            case "C#": midi = 1
            case "D": midi = 2
            case "D#": midi = 3
            case "E": midi = 4
            case "F": midi = 5
            case "F#": midi = 6
            case "G": midi = 7
            case "G#": midi = 8
            case "A": midi = 9
            case "A#": midi = 10
            case "B": midi = 11
            default: midi = 0
            }
            let midiTotal = midi + (octave + 1) * 12
            let refFreq = 440.0 * pow(2.0, Double(midiTotal - 69) / 12.0)
            list.append(
                NoteSpec(
                    name: name, octave: octave, refFreq: refFreq,
                    thickness: thickness, baseColor: baseColor))
        }
        processingLock.lock()
        targetNotes = list
        processingLock.unlock()
    }

    @objc
    func startRecording() {
        if isRecording || captureInvalidated { return }

        let session = AVAudioSession.sharedInstance()
        do {
            // The tuner plays reference notes while listening. Measurement mode
            // reduces playback level for the whole app's shared audio session.
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothA2DP])
            // Activation can partially succeed before throwing. Balance it once.
            captureSessionRequested = true
            try session.setActive(true)
        } catch {
            print("Audio session start error: \(error)")
            stopRecording()
            return
        }
        guard session.isInputAvailable else {
            stopRecording()
            return
        }

        // iOS suppresses haptics with an active input unless this session opts in.
        if #available(iOS 13.0, *), !session.allowHapticsAndSystemSoundsDuringRecording {
            do {
                try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
                restoreRecordingHaptics = true
            } catch {
                print("Tuner haptics session error: \(error)")
            }
        }

        audioEngine = AVAudioEngine()
        inputNode = audioEngine?.inputNode
        guard let inputNode = inputNode else { stopRecording(); return }

        let hardware = inputNode.inputFormat(forBus: 0)
        let format = inputNode.outputFormat(forBus: 0)
        guard hardware.sampleRate.isFinite, hardware.sampleRate > 0, hardware.channelCount > 0,
              format.sampleRate.isFinite, format.sampleRate > 0, format.channelCount > 0 else {
            stopRecording()
            return
        }
        sampleRate = format.sampleRate
        let bufferSize = AVAudioFrameCount(max(sampleRate / Double(Self.BUF_PER_SEC), 2048))

        let generation = captureGeneration
        inputNode.installTap(onBus: 0, bufferSize: bufferSize, format: format) {
            [weak self] buffer, _ in
            guard let self = self else { return }
            guard let channelData = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
            self.processingLock.lock()
            defer { self.processingLock.unlock() }
            guard generation == self.captureGeneration else { return }
            let floatData = UnsafeBufferPointer(start: channelData, count: Int(buffer.frameLength))

            let rms = sqrt(floatData.reduce(0) { $0 + $1 * $1 } / Float(floatData.count))
            if rms < 0.003 {
                self.resetPitch()
                self.sendEvent(
                    "onAudioBuffer",
                    body: [
                        "rms": Double(rms),
                        "note": "Silence",
                        "pitch": 0.0,
                        "refFreq": 0.0,
                        "octave": 0,
                        "direction": "=",
                    ])
                return
            }

            let rawPitch = self.estimatePitch(floatData, sampleRate: buffer.format.sampleRate)
            let pitch = self.smoothPitch(rawPitch)
            var noteData = self.frequencyToNoteData(pitch)
            noteData["rms"] = Double(rms)
            if self.targetNotes.isEmpty {
                let step = max(1, min(floatData.count, 1024) / 256)
                noteData["samples"] = (0..<min(256, floatData.count / step)).map { index in
                    (0..<step).reduce(0.0) { $0 + Double(floatData[index * step + $1]) } / Double(step)
                }
                noteData["sampleRate"] = buffer.format.sampleRate / Double(step)
            }
            self.sendEvent("onAudioBuffer", body: noteData)
        }
        tapInstalled = true

        do {
            try audioEngine?.start()
            isRecording = true
        } catch {
            print("AudioEngine start error: \(error)")
            stopRecording()
        }
    }

    @objc(restartRecording:rejecter:)
    func restartRecording(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        stopRecording()
        startRecording()
        resolve(isRecording)
    }

    @objc
    func stopRecording() {
        guard captureSessionRequested else { return }
        captureSessionRequested = false
        isRecording = false
        // Retire callbacks before removing the tap. A new capture may already
        // be running when an old buffer reaches the processing lock.
        processingLock.lock()
        captureGeneration &+= 1
        resetPitch()
        processingLock.unlock()
        if tapInstalled { inputNode?.removeTap(onBus: 0) }
        tapInstalled = false
        inputNode = nil
        audioEngine?.stop()
        audioEngine = nil
        let session = AVAudioSession.sharedInstance()
        if #available(iOS 13.0, *), restoreRecordingHaptics {
            try? session.setAllowHapticsAndSystemSoundsDuringRecording(false)
            restoreRecordingHaptics = false
        }
        do {
            try session.setActive(false, options: .notifyOthersOnDeactivation)
        } catch {
            print("Audio session stop error: \(error)")
        }
    }

    override func invalidate() {
        captureInvalidated = true
        stopRecording()
        super.invalidate()
    }

    @objc
    func getSampleRate(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        resolve(sampleRate)
    }

    @objc
    func getBufPerSec(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
        resolve(Self.BUF_PER_SEC)
    }

    // MARK: - Pitch и ноты

    private func resetPitch() {
        pitchHistory.removeAll()
        harmonicCandidate = 0
        harmonicFrames = 0
        previousRms = 0
        pendingPitch = 0
        missingFrames = 0
    }

    private func smoothPitch(_ pitch: Float) -> Float {
        guard pitch.isFinite, pitch > 0 else {
            pendingPitch = 0
            missingFrames += 1
            if missingFrames >= 3 { resetPitch() }
            return 0
        }
        missingFrames = 0
        let previous = pitchHistory.first
        let cents = previous.map { 1200 * log2(pitch / $0) } ?? 0
        if previous == nil || abs(cents) >= 100 {
            let confirmed = pendingPitch > 0 && abs(1200 * log2(pitch / pendingPitch)) < 50
            if !confirmed {
                pendingPitch = pitch
                return previous ?? 0
            }
        }
        pendingPitch = 0
        let smoothed: Float
        if let previous = previous, abs(cents) < 100 {
            smoothed = previous * pow(2, cents * 0.35 / 1200)
        } else {
            smoothed = pitch
        }
        pitchHistory = [smoothed]
        return smoothed
    }

    private func frequencyToNoteData(_ freq: Float) -> [String: Any] {
        var map: [String: Any] = [:]
        if freq <= 20 || freq > 5000 || freq.isNaN || freq.isInfinite {
            map["note"] = "Silence"
            map["pitch"] = 0.0
            map["refFreq"] = 0.0
            map["octave"] = 0
            map["direction"] = "="
            return map
        }

        if let closest = targetNotes.min(by: {
            abs(log2(Double(freq) / $0.refFreq)) < abs(log2(Double(freq) / $1.refFreq))
        }) {
            let cents = 1200 * log2(Double(freq) / closest.refFreq)
            let direction: String
            if cents > 5 {
                direction = ">"
            } else if cents < -5 {
                direction = "<"
            } else {
                direction = "="
            }

            map["note"] = closest.name
            map["pitch"] = Double(freq)
            map["refFreq"] = closest.refFreq
            map["octave"] = closest.octave
            map["direction"] = direction
            if let thickness = closest.thickness { map["thickness"] = thickness }
            if let baseColor = closest.baseColor { map["baseColor"] = baseColor }
            return map
        }

        let midiExact = 69 + 12 * log2(Double(freq) / 440.0)
        let midi = Int(round(midiExact))
        let noteNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
        let noteIndex = (midi % 12 + 12) % 12
        let note = noteNames[noteIndex]
        let octave = midi / 12 - 1
        let refFreq = 440.0 * pow(2.0, Double(midi - 69) / 12.0)
        let cents = 1200 * log2(Double(freq) / refFreq)
        let direction: String
        if cents > 5 {
            direction = ">"
        } else if cents < -5 {
            direction = "<"
        } else {
            direction = "="
        }

        map["note"] = note
        map["pitch"] = Double(freq)
        map["refFreq"] = refFreq
        map["octave"] = octave
        map["direction"] = direction
        return map
    }
    private func estimatePitch(_ buffer: some RandomAccessCollection<Float>, sampleRate: Double) -> Float {
        guard !buffer.isEmpty, sampleRate > 0, sampleRate.isFinite else { return 0 }
        let mean = buffer.reduce(0.0) { $0 + Double($1) } / Double(buffer.count)
        let norm = buffer.map { Double($0) - mean }
        // Window energies are shared by every lag; only the dot product needs
        // to traverse the samples again for each candidate period.
        var energyPrefix = [Double](repeating: 0, count: norm.count + 1)
        for i in norm.indices { energyPrefix[i + 1] = energyPrefix[i] + norm[i] * norm[i] }
        let rms = sqrt(energyPrefix[norm.count] / Double(norm.count))
        guard rms >= 0.003 else { return 0 }
        let sustaining = previousRms > 0 && rms <= previousRms * 1.2
        previousRms = rms
        let minLag = max(1, Int(sampleRate / 2500))
        let maxLag = min(Int(sampleRate / 32), buffer.count / 2 - 1)
        guard maxLag >= minLag else { return 0 }
        var correlations = [Double](repeating: 0, count: maxLag + 2)
        norm.withUnsafeBufferPointer { samples in
            guard let start = samples.baseAddress else { return }
            for lag in 0...(maxLag + 1) {
                let count = vDSP_Length(norm.count - lag)
                var correlation = 0.0
                vDSP_dotprD(start, 1, start + lag, 1, &correlation, count)
                let leftEnergy = energyPrefix[norm.count - lag]
                let rightEnergy = energyPrefix[norm.count] - energyPrefix[lag]
                let energy = sqrt(leftEnergy * rightEnergy)
                correlations[lag] = energy > 0 ? correlation / energy : 0
            }
        }
        let bestCorrelation = correlations[minLag...maxLag].max() ?? 0
        guard bestCorrelation >= 0.6 else { return 0 }
        // Relax peak selection for noisy/inharmonic strings without accepting clean overtones.
        let tolerance = max(0.9, 1 - 4 * (1 - bestCorrelation))
        let peakThreshold = min(0.99, tolerance)
        // Noise can create local maxima on the initial zero-lag lobe, before any period.
        guard let firstZero = (1...maxLag).first(where: { correlations[$0] <= 0 }) else { return 0 }
        let peaks = (max(minLag, firstZero + 1)..<(maxLag + 1)).filter {
            correlations[$0] >= correlations[$0 - 1] && correlations[$0] > correlations[$0 + 1]
        }
        func peakCorrelation(_ lag: Int) -> Double {
            let delta = correlations[lag - 1] - correlations[lag + 1]
            let curvature = correlations[lag - 1] - 2 * correlations[lag] + correlations[lag + 1]
            let shift = curvature != 0 ? max(-0.5, min(0.5, 0.5 * delta / curvature)) : 0
            return correlations[lag] - 0.25 * delta * shift
        }
        guard let firstLag = peaks.first(where: { correlations[$0] >= bestCorrelation * peakThreshold }) else { return 0 }
        // Keep the strongest peak in this positive lobe, not a ripple on its rising edge.
        let endLag = (firstLag...maxLag).first(where: { correlations[$0] <= 0 }) ?? (maxLag + 1)
        guard let bestLag = peaks.filter({ $0 >= firstLag && $0 < endLag })
            .max(by: { correlations[$0] < correlations[$1] }) else { return 0 }
        func frequency(_ lag: Int) -> Double {
            let left = correlations[lag - 1]
            let right = correlations[lag + 1]
            let curvature = left - 2 * correlations[lag] + right
            let shift = curvature != 0 ? max(-0.5, min(0.5, 0.5 * (left - right) / curvature)) : 0
            return sampleRate / (Double(lag) + shift)
        }
        func amplitude(_ frequency: Double) -> Double {
            var real = 0.0
            var imaginary = 0.0
            for i in norm.indices {
                let windowed = norm[i] * (0.5 - 0.5 * cos(2 * Double.pi * Double(i) / Double(norm.count - 1)))
                let phase = 2 * Double.pi * frequency * Double(i) / sampleRate
                real += windowed * cos(phase)
                imaginary += windowed * sin(phase)
            }
            return sqrt(real * real + imaginary * imaginary)
        }
        var detected = frequency(bestLag)
        // Short candidate periods lose peak height on the integer sample grid.
        // Refine their correlation and require actual energy before correcting a subharmonic.
        if let refined = peaks.first(where: { lag in
            guard lag < 64, peakCorrelation(lag) >= bestCorrelation * peakThreshold else { return false }
            let candidate = frequency(lag)
            let ratio = candidate / detected
            let multiple = ratio.rounded()
            return (2...3).contains(multiple) && abs(1200 * log2(ratio / multiple)) < 35 &&
                amplitude(candidate) > amplitude(detected) * 4
        }) { detected = frequency(refined) }
        // Two tones can correlate best at a shared period with no energy at its frequency.
        // Only refine a dominant sinusoid, preserving weak but audible fundamentals.
        let bin = sampleRate / Double(norm.count)
        func peakAt(_ freq: Double, _ center: Double) -> Double? {
            let left = amplitude(freq - bin)
            let right = amplitude(freq + bin)
            guard center > max(left, right) else { return nil }
            return freq + bin * 2 * (right - left) / (left + 2 * center + right)
        }
        if let first = peaks.first, correlations[first] >= 0.6, correlations[first] < 0.99 {
            let candidate = frequency(first)
            if let peak = peakAt(candidate, amplitude(candidate)) {
                let strength = amplitude(peak)
                // Compare at the peak, since an adjacent tone can leak into the expected bin.
                if 4 * strength >= 0.9 * sqrt(2.0) * rms * Double(norm.count - 1) {
                    let lower = first == bestLag ? 0.0 : amplitude(detected)
                    let fundamental = lower >= strength * 0.08 ? peakAt(detected, lower) : nil
                    if fundamental.map({ abs(1200 * log2($0 / detected)) <= 50 }) != true {
                        detected = peak
                    }
                }
            }
        }
        // The lag tolerance can admit an overtone early. Only restore a longer period
        // when a separate fundamental agrees with it within the tuner's in-tune range.
        if tolerance > peakThreshold, peakCorrelation(bestLag) < bestCorrelation * tolerance,
           let first = peaks.first,
           let full = peaks.first(where: { peakCorrelation($0) >= bestCorrelation * tolerance }), full > bestLag {
            let low = frequency(full)
            let center = amplitude(low)
            if let precise = peakAt(low, center), center >= amplitude(frequency(first)) * 0.08,
               abs(1200 * log2(precise / low)) <= 5 {
                detected = low
            }
        }
        harmonicFrames = harmonicCandidate > 0 && abs(1200 * log2(detected / harmonicCandidate)) < 50 ? harmonicFrames + 1 : 1
        harmonicCandidate = detected
        guard let lastPitch = pitchHistory.first else { return Float(detected) }
        let previous = Double(lastPitch)
        let ratio = max(detected, previous) / min(detected, previous)
        let harmonic = ratio.rounded()
        if harmonicFrames > 10, detected < previous, amplitude(detected) > amplitude(previous) * 0.08 { return Float(detected) }
        guard sustaining, (2...12).contains(harmonic), abs(1200 * log2(ratio / harmonic)) <= 70 else { return Float(detected) }
        guard let trackedLag = peaks.filter({
            correlations[$0] >= max(0.45, bestCorrelation * 0.5) &&
                abs(1200 * log2(frequency($0) / previous)) < 50
        }).max(by: { correlations[$0] < correlations[$1] }) else { return Float(detected) }
        var tracked = frequency(trackedLag)
        // Low interference can shift the correlation peak away from the ringing string.
        if detected < tracked, let peak = peakAt(tracked, amplitude(tracked)),
           abs(1200 * log2(peak / previous)) < 50 {
            tracked = peak
        }
        // Follow a measured peak, never substitute the previous frequency itself.
        let requiredSupport = detected < tracked ? 1.25 : 0.08
        let support = amplitude(tracked)
        let required = amplitude(detected) * requiredSupport
        if support > required { return Float(tracked) }
        // On a decaying string the second partial can outlast the fundamental.
        // Odd partials still distinguish its period from a true octave change.
        if detected > tracked, harmonic == 2 {
            let third = amplitude(3 * tracked)
            let fifth = amplitude(5 * tracked)
            if support * support + third * third + fifth * fifth > required * required {
                return Float(tracked)
            }
        }
        return Float(detected)
    }

    // MARK: - RCTEventEmitter

    override func supportedEvents() -> [String]! {
        return ["onAudioBuffer"]
    }

    private func sendEvent(_ name: String, body: [String: Any]) {
        self.sendEvent(withName: name, body: body)
    }
}
