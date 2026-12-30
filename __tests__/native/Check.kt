import com.freetune.MicrophoneStreamModule
import com.freetune.RecordingPolish
import com.facebook.react.bridge.ReactApplicationContext
import android.media.AudioRecord
import java.util.concurrent.TimeUnit
import kotlin.math.*
import java.io.File
import javax.sound.sampled.AudioSystem

fun checkAccuracy(module: MicrophoneStreamModule, recordingsDirectory: File) {
    val estimator = module.javaClass.getDeclaredMethod("estimatePitch", ShortArray::class.java, Int::class.javaPrimitiveType).apply { isAccessible = true }
    val smoother = module.javaClass.getDeclaredMethod("smoothPitch", Float::class.javaPrimitiveType).apply { isAccessible = true }
    val reset = module.javaClass.getDeclaredMethod("resetPitch").apply { isAccessible = true }
    val noteData = module.javaClass.getDeclaredMethod("frequencyToNoteData", Float::class.javaPrimitiveType).apply { isAccessible = true }
    fun estimate(samples: ShortArray, rate: Int) = (estimator.invoke(module, samples, rate) as Float).toDouble()
    fun track(samples: ShortArray, rate: Int) = (smoother.invoke(module, estimate(samples, rate).toFloat()) as Float).toDouble()
    fun tone(frequency: Double, rate: Int, frame: Int, level: Double): ShortArray = ShortArray(rate / 15) { i ->
        val phase = 2 * PI * frequency * (frame * (rate / 15) + i) / rate
        ((0.4 * sin(phase) + 0.15 * sin(2 * phase) + 0.06 * sin(3 * phase)) * level * 32767).toInt().toShort()
    }
    val failures = mutableListOf<String>()
    var worst = 0.0
    var cases = 0
    var transitions = 0
    var registerCases = 0
    for (rate in listOf(44100, 48000)) for (frequency in listOf(55.0, 65.4064, 2400.0)) {
        reset.invoke(module)
        var seed = 673
        val samples = ShortArray(2048) { i ->
            seed = 1664525 * seed + 1013904223
            val noise = ((seed ushr 8) / 8388608.0 - 1) * 0.25
            (10000 * (sin(2 * PI * frequency * i / rate) + noise)).toInt().toShort()
        }
        val pitch = estimate(samples, rate)
        if (pitch <= 0 || abs(1200 * log2(pitch / frequency)) > 100)
            failures.add("Noisy tone: rate=$rate frequency=$frequency pitch=$pitch")
    }
    for (rate in listOf(44100, 48000)) for (low in listOf(73.4162, 110.0, 146.8324, 196.0)) {
        for (harmonic in 2..5) {
            reset.invoke(module)
            val samples = ShortArray(rate / 15) { i ->
                val phase = 2 * PI * low * i / rate
                (5000 * (sin(harmonic * phase) + 0.1 * sin(phase))).toInt().toShort()
            }
            val pitch = estimate(samples, rate)
            if (pitch <= 0 || abs(1200 * log2(pitch / low)) > 3)
                failures.add("Weak fundamental: rate=$rate low=$low harmonic=$harmonic pitch=$pitch")
        }
    }
    val mixtures = listOf(196.0 to 253.0, 329.63 to 253.0, 440.0 to 253.0,
        293.66 to 87.0, 493.88 to 173.0, 146.83 to 551.0)
    for (rate in listOf(44100, 48000)) for ((frequency, interference) in mixtures) {
        reset.invoke(module)
        repeat(5) { frame ->
            val samples = ShortArray(rate / 15) { i ->
                val phase = 2 * PI * (frame * (rate / 15) + i) / rate
                (5000 * (sin(frequency * phase) + 0.25 * sin(interference * phase))).toInt().toShort()
            }
            val pitch = estimate(samples, rate)
            if (pitch <= 0 || abs(1200 * log2(pitch / frequency)) > 25)
                failures.add("Tonal interference: rate=$rate frequency=$frequency pitch=$pitch")
        }
    }
    for (rate in listOf(44100, 48000)) for (midi in 40..95) for (harmonics in 0..2) {
        val frequency = 440.0 * 2.0.pow((midi - 69) / 12.0)
        reset.invoke(module)
        val pitches = (0..9).map { frame ->
            val samples = ShortArray(rate / 15) { i ->
                val phase = 2 * PI * frequency * (frame * (rate / 15) + i) / rate
                val value = when (harmonics) {
                    1 -> 0.08 * sin(phase) + 0.35 * sin(2 * phase) + 0.12 * sin(3 * phase)
                    2 -> 0.035 * sin(phase) + 0.35 * sin(2 * phase) + 0.01 * sin(3 * phase)
                    else -> 0.4 * sin(phase)
                }
                (value * 32767).toInt().toShort()
            }
            track(samples, rate)
        }
        registerCases++
        if (pitches.drop(3).any { it <= 0 || abs(1200 * log2(it / frequency)) > 3 }) failures.add("Register rate=$rate midi=$midi harmonics=$harmonics expected=$frequency pitches=$pitches")
    }

    for (rate in listOf(44100, 48000)) for (low in listOf(73.4162, 82.4069)) {
        reset.invoke(module)
        repeat(8) { frame -> track(tone(low * 2, rate, frame, 1.0), rate) }
        val pitches = (0 until 60).map { frame ->
            val samples=ShortArray(rate / 15) { i ->
                val phase=2*PI*low*(frame*(rate/15)+i)/rate
                ((0.035*sin(phase)+0.35*sin(2*phase)+0.01*sin(3*phase))*0.3*32767).toInt().toShort()
            }
            track(samples, rate)
        }
        check(pitches.drop(12).all { it > 0 && abs(1200*log2(it/low)) < 3 }) { "Octave lock after high-to-low transition: rate=$rate low=$low last=${pitches.last()}" }
    }
    println("Full-register matrix: $registerCases combinations, ${registerCases * 10} frames")
    for (rate in listOf(44100, 48000)) {
        for (reference in listOf(400.0, 480.0)) {
            for (midi in listOf(28, 95)) {
                for (detune in listOf(-50, 0, 50)) {
                    val frequency = reference * 2.0.pow((midi - 69) / 12.0 + detune / 1200.0)
                    reset.invoke(module)
                    val pitch = estimate(tone(frequency, rate, 0, 0.8), rate)
                    if (pitch <= 0 || abs(1200 * log2(pitch / frequency)) > 3) failures.add("Calibration edge failed rate=$rate frequency=$frequency pitch=$pitch")
                }
            }
        }
    }
    for (rate in listOf(44100, 48000)) {
        val frequencies = listOf(82.4069, 110.0, 146.8324, 195.9977, 246.9417, 329.6276)
        for (low in frequencies) for (partial in listOf(3, 5)) {
            reset.invoke(module)
            repeat(5) { frame -> track(tone(low, rate, frame, 1.0), rate) }
            for (frame in 5..14) {
                val tail = ShortArray(rate / 15) { i ->
                    val phase = 2 * PI * low * (frame * (rate / 15) + i) / rate
                    (5000 * (sin(2 * phase) + 0.25 * sin(partial * phase))).toInt().toShort()
                }
                val pitch = track(tail, rate)
                if (pitch <= 0 || abs(1200 * log2(pitch / low)) > 10)
                    failures.add("Missing fundamental: rate=$rate low=$low partial=$partial frame=$frame pitch=$pitch")
            }
            val octave = (15..19).map { frame -> track(tone(2 * low, rate, frame, 0.25), rate) }
            check(octave.drop(2).all { it > 0 && abs(1200 * log2(it / (2 * low))) < 3 }) {
                "True octave change blocked: rate=$rate low=$low pitches=$octave"
            }
        }
        for (from in frequencies) for (to in frequencies.filter { it != from }) {
            for (level in listOf(0.3, 1.0, 1.5)) {
                reset.invoke(module)
                repeat(5) { frame -> track(tone(from, rate, frame, 1.0), rate) }
                val pitches = (0..4).map { frame -> track(tone(to, rate, frame + 5, level), rate) }
                if (pitches.drop(2).any { it <= 0 || abs(1200 * log2(it / to)) > 3 }) failures.add("Slow/stuck transition $from -> $to at $rate, level=$level: $pitches")
                transitions++
            }
        }
        for (frequency in frequencies) {
            reset.invoke(module)
            repeat(60) { frame ->
                val cents = frame / 3.0
                val detuned = frequency * 2.0.pow(cents / 1200)
                val pitch = track(tone(detuned, rate, frame, exp(-frame / 20.0)), rate)
                if (frame >= 3 && (pitch <= 0 || abs(1200 * log2(pitch / detuned)) > 3)) failures.add("Decay/drift failed $frequency at $rate frame=$frame pitch=$pitch")
            }
            repeat(3) {
                if (track(ShortArray(rate / 15), rate) != 0.0) failures.add("Stale output after silence")
            }
            val restarted = (0..2).map { track(tone(440.0, rate, it, 0.2), rate) }.last()
            if (restarted <= 0 || abs(1200 * log2(restarted / 440)) > 3) failures.add("Stale state after silence")
        }
    }
    for (rate in listOf(44100, 48000)) {
        for (reference in listOf(73.4162, 82.4069, 110.0, 146.8324, 195.9977, 246.9417, 329.6276, 440.0, 987.7666)) {
            for (detune in listOf(-50, -10, 0, 10, 50)) {
                val frequency = reference * 2.0.pow(detune / 1200.0)
                for (harmonics in 0..2) {
                    val random = java.util.Random(42)
                    val samples = ShortArray(rate / 15) { i ->
                        val phase = 2 * PI * frequency * i / rate
                        val signal = when (harmonics) {
                            1 -> 0.08 * sin(phase) + 0.35 * sin(2 * phase) + 0.12 * sin(3 * phase)
                            2 -> 0.035 * sin(phase) + 0.35 * sin(2 * phase) + 0.01 * sin(3 * phase)
                            else -> 0.4 * sin(phase)
                        }
                        ((signal + (random.nextDouble() - 0.5) * 0.02) * 32767).toInt().toShort()
                    }
                    reset.invoke(module)
                    val pitch = estimate(samples, rate)
                    val error = if (pitch > 0) abs(1200 * log2(pitch / frequency)) else Double.POSITIVE_INFINITY
                    worst = max(worst, error)
                    cases++
                    if (error > 3) failures.add("rate=$rate frequency=$frequency harmonics=$harmonics pitch=$pitch error=$error cents")
                }
            }
        }
        val random = java.util.Random(7)
        val noise = ShortArray(rate / 15) { ((random.nextDouble() - 0.5) * 12000).toInt().toShort() }
        if (estimate(noise, rate) != 0.0) failures.add("Noise accepted at $rate")
        if (estimate(ShortArray(rate / 15), rate) != 0.0) failures.add("Silence accepted at $rate")
        val quiet = ShortArray(rate / 15) { i -> ((0.02 + 0.008 * sin(2 * PI * 82.4069 * i / rate)) * 32767).toInt().toShort() }
        val quietPitch = estimate(quiet, rate)
        if (quietPitch <= 0 || abs(1200 * log2(quietPitch / 82.4069)) > 3) failures.add("Quiet tone with DC offset failed at $rate: $quietPitch")
    }
    var windowCases = 0
    for (rate in listOf(22050, 44100, 48000)) for (size in listOf(256, 511, 1024, 2048, 4096)) {
        val frequency = rate * 12.0 / size
        for (level in listOf(0.0044, 0.02, 0.4)) for (offset in listOf(-0.3, 0.0, 0.3)) {
            reset.invoke(module)
            val samples = ShortArray(size) { i ->
                ((offset + level * sin(2 * PI * frequency * i / rate)) * 32767).toInt().toShort()
            }
            val pitch = estimate(samples, rate)
            check(pitch > 0 && abs(1200 * log2(pitch / frequency)) < 3) {
                "Window energy regression: rate=$rate size=$size level=$level offset=$offset pitch=$pitch"
            }
            windowCases++
        }
        check(estimate(ShortArray(size) { 8192 }, rate) == 0.0) { "DC-only window accepted at size=$size" }
    }
    println("Window energy matrix: $windowCases variable-sized, quiet and DC-offset signals passed.")
    reset.invoke(module)
    repeat(5) { smoother.invoke(module, 82.4069f) }
    smoother.invoke(module, 329.6276f)
    val switched = smoother.invoke(module, 329.6276f) as Float
    if (abs(1200 * log2(switched / 329.6276)) > 3) failures.add("String transition retained old pitch: $switched")
    if (smoother.invoke(module, 0f) as Float != 0f) failures.add("Invalid estimate retained old pitch")
    smoother.invoke(module, 110f)
    val adjusted = (110 * 2.0.pow(10.0 / 1200)).toFloat()
    var settled = 0f
    repeat(8) { settled = smoother.invoke(module, adjusted) as Float }
    if (abs(1200 * log2(settled / adjusted)) > 0.5) failures.add("Slow tuning adjustment did not settle: $settled")
    for (reference in listOf(82.4069, 110.0, 146.8324, 195.9977, 246.9417, 329.6276)) {
        for (cents in listOf(-6, -4, 0, 4, 6)) {
            val data = noteData.invoke(module, (reference * 2.0.pow(cents / 1200.0)).toFloat()) as com.facebook.react.bridge.WritableMap
            val expectedDirection = when { cents < -5 -> "<"; cents > 5 -> ">"; else -> "=" }
            if (data.values["direction"] != expectedDirection) failures.add("Inconsistent cents tolerance: $reference, $cents")
        }
    }
    var labeledFrames = 0
    var detectedLabeledFrames = 0
    var longestGap = 0
    var slowestOnset = 0
    for (rate in listOf(44100, 48000)) {
        for (reference in listOf(82.4069, 110.0, 146.8324, 195.9977, 246.9417, 329.6276)) {
            reset.invoke(module)
            var gap = 0
            var firstDetection = 30
            repeat(30) { frame ->
                val pitch = estimate(tone(reference, rate, frame, 0.2 * exp(-frame / 40.0)), rate)
                val correct = pitch > 0 && abs(1200 * log2(pitch / reference)) < 10
                labeledFrames++
                if (correct) {
                    detectedLabeledFrames++
                    firstDetection = min(firstDetection, frame)
                    gap = 0
                } else gap++
                longestGap = max(longestGap, gap)
            }
            slowestOnset = max(slowestOnset, firstDetection)
        }
    }
    val detectionRatio = detectedLabeledFrames.toDouble() / labeledFrames
    if (detectionRatio < 0.95 || longestGap > 2 || slowestOnset > 2)
        failures.add("Labeled synthetic continuity: recall=$detectionRatio, gap=$longestGap, onset=$slowestOnset frames")
    println("Labeled synthetic detector continuity: $detectedLabeledFrames/$labeledFrames frames, longest gap=$longestGap, latest onset=$slowestOnset frames (15 fps). Real recordings remain unlabelled.")
    val recordings = recordingsDirectory.listFiles { f -> f.extension == "wav" && f.name != "nylon_all.wav" } ?: emptyArray()
    check(recordings.size == 10) { "Expected ten guitar recordings in $recordingsDirectory" }
    for (framesPerSecond in listOf(15, 10)) for (file in recordings.sortedBy { it.name }) {
        AudioSystem.getAudioInputStream(file).use { audio ->
            val bytes = audio.readBytes()
            val rate = audio.format.sampleRate.toInt()
            val samples = ShortArray(bytes.size / 2) { i -> ((bytes[i * 2].toInt() and 255) or (bytes[i * 2 + 1].toInt() shl 8)).toShort() }
            val frames = samples.toList().chunked(rate / framesPerSecond).filter { it.size == rate / framesPerSecond }
            val energy = frames.map { frame -> sqrt(frame.sumOf { (it / 32768.0).pow(2) } / frame.size) }
            val floor = max(0.01, (energy.maxOrNull() ?: 0.0) * 0.1)
            val expected = when {
                file.name.startsWith("1st") -> 329.6276
                file.name.startsWith("5th") -> 110.0
                file.name.startsWith("6th") -> 82.4069
                else -> 146.8324
            }
            reset.invoke(module)
            var locked = false
            var decayErrors = 0
            var detectedFrames = 0
            val tracked = frames.mapIndexed { index, frame ->
                val rawPitch = estimate(frame.toShortArray(), rate).toFloat()
                if (energy[index] >= floor && rawPitch > 0) detectedFrames++
                val pitch = (smoother.invoke(module, rawPitch) as Float).toDouble()
                val correct = pitch > 0 && abs(1200 * log2(pitch / expected)) < 100
                if (correct) locked = true
                if (locked && energy[index] >= floor && pitch > 0 && !correct) {
                    decayErrors++
                }
                pitch
            }
            if (decayErrors > 0) failures.add("Decay register jumps in ${file.name} at $framesPerSecond fps: $decayErrors")
            val pitches = tracked.filterIndexed { index, _ -> energy[index] >= floor }.filter { it > 0 }.sorted()
            val eligible = energy.count { it >= floor }
            if (pitches.size < 10 || pitches.size < detectedFrames * 0.8) failures.add("Tracker discarded too many detected frames in ${file.name}: ${pitches.size}/$detectedFrames")
            val correctRegister = pitches.count { abs(1200 * log2(it / expected)) < 100 }
            val ratio = correctRegister.toDouble() / pitches.size.coerceAtLeast(1)
            println("Recording ${file.name}: voiced=${pitches.size}/$eligible, correct register=${100*ratio}%, median=${pitches.getOrNull(pitches.size / 2)} Hz (not a calibrated reference)")
            // Uncalibrated recordings may contain other resonances; verify the dominant register,
            // while reporting frame-level ambiguity rather than treating it as reference accuracy.
            val median = pitches.getOrNull(pitches.size / 2) ?: 0.0
            if (median <= 0 || abs(1200 * log2(median / expected)) >= 100) failures.add("Wrong dominant register in ${file.name}: $median")
        }
    }
    println("Accuracy: $cases cases, worst=$worst cents; $transitions string transitions, 12 decay/drift sequences; failures=${failures.size}")
    failures.take(40).forEach { println(it) }
    check(failures.isEmpty()) { "Pitch accuracy regression" }
}
fun main(args: Array<String>) {
    checkRecognitionCancellation()
    for (rate in listOf(22050, 44100, 48000)) {
        val silence = RecordingPolish(rate)
        check((0 until rate).all { silence.process(0.0) == 0.0 })
        fun rms(frequency: Double, level: Double): Double {
            val effect = RecordingPolish(rate)
            var energy = 0.0
            for (i in 0 until rate * 2) {
                val value = effect.process(level * sin(2 * PI * frequency * i / rate))
                check(value.isFinite() && abs(value) <= .880001)
                if (i >= rate) energy += value * value
            }
            return sqrt(energy / rate)
        }
        check(rms(20.0, .2) < rms(440.0, .2) * .4)
        check(rms(440.0, .02) > .02 / sqrt(2.0) * .6)
        println("Tone balance $rate: ${rms(380.0, .02)}, ${rms(1000.0, .02)}, ${rms(3200.0, .02)}")
        check(rms(380.0, .02) < rms(1000.0, .02))
        check(rms(3200.0, .02) < rms(1000.0, .02))
        check(rms(440.0, 1.0) / rms(440.0, .1) < 8)
        val impulse = RecordingPolish(rate)
        impulse.process(1.0)
        var tail = 0.0
        repeat(rate / 4) { i -> val value = impulse.process(0.0); if (i > rate / 50) tail += value * value }
        check(tail > .00001)
        repeat(rate * 3) { impulse.process(0.0) }
        check(abs(impulse.process(0.0)) < .00001)
    }
    println("Recording polish: silence, rumble, gain, compression, limiting and room decay passed at three sample rates.")
    val context = ReactApplicationContext()
    val module = MicrophoneStreamModule(context)
    try {
    AudioRecord.permissionGranted = false
    module.startRecording()
    check(context.events.isEmpty())
    check(AudioRecord.readers.get() == 0)
    AudioRecord.permissionGranted = true
    repeat(200) {
        module.startRecording()
        module.startRecording()
        val event = context.events.poll(2, TimeUnit.SECONDS) ?: error("No audio event")
        check(event.values["note"] == "Silence")
        check(event.values["rms"] == 0.0)
        module.stopRecording()
        module.stopRecording()
        check(Thread.getAllStackTraces().keys.none { it.name == "MicrophoneCapture" && it.isAlive })
    }
    module.invalidate()
    check(AudioRecord.released.get() == 200)
    val originalMinimum = AudioRecord.minimumBytes
    try {
        for (minimum in listOf(8192, 2940)) {
            AudioRecord.minimumBytes = minimum
            val probeContext = ReactApplicationContext()
            val probe = MicrophoneStreamModule(probeContext)
            try {
                probe.startRecording()
                check(probeContext.events.poll(2, TimeUnit.SECONDS) != null)
                val samples = 44100 / MicrophoneStreamModule.BUF_PER_SEC
                check(AudioRecord.requestedShorts == samples) {
                    "Minimum $minimum bytes changed tuner window to ${AudioRecord.requestedShorts} samples, expected $samples"
                }
                check(AudioRecord.allocatedBytes >= maxOf(minimum, samples * Short.SIZE_BYTES)) {
                    "Capture buffer ${AudioRecord.allocatedBytes} bytes cannot hold one PCM16 window"
                }
            } finally { probe.invalidate() }
        }
    } finally { AudioRecord.minimumBytes = originalMinimum }
    repeat(3) {
        var restarted: Any? = null
        module.restartRecording(object: com.facebook.react.bridge.Promise {
            override fun resolve(value: Any) { restarted = value }
        })
        check(restarted == true)
        check(context.events.poll(2, TimeUnit.SECONDS) != null)
        check(AudioRecord.readers.get() <= 1)
    }
    module.stopRecording()
    AudioRecord.permissionGranted = false
    module.restartRecording(object: com.facebook.react.bridge.Promise {
        override fun resolve(value: Any) { check(value == false) }
    })
    check(AudioRecord.readers.get() == 0)
    AudioRecord.permissionGranted = true
    println("Acknowledged capture restarts release the old reader and report denied permission.")
    for (frequency in listOf(82.41, 110.0, 146.83, 196.0, 246.94, 329.63, 440.0)) {
        context.events.clear()
        AudioRecord.frequency = frequency
        module.startRecording()
        var event = context.events.poll(2, TimeUnit.SECONDS) ?: error("No tone event")
        if (event.values["note"] == "Silence") event = context.events.poll(2, TimeUnit.SECONDS) ?: error("No confirmed tone event")
        val pitch = event.values["pitch"] as? Double ?: error("Missing pitch")
        module.stopRecording()
        val cents = 1200 * kotlin.math.log2(pitch / frequency)
        check(kotlin.math.abs(cents) < 10) { "Frequency $frequency detected as $pitch ($cents cents)" }
    }
    println("Seven synthetic guitar/reference tones detected within 10 cents.")
    println("Native Kotlin source passed 200 start/stop cycles, idempotent calls, no overlapping readers, silence RMS, and release checks with deterministic device stubs.")
    checkAccuracy(module, File(args[0]))
    checkRecorderStop(File(args[1]))
    checkRecordingFiles(File(args[1]), File(File(args[0]).parentFile, "guitar-recordings"))
    } finally { module.invalidate() }
}
