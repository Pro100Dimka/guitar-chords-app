// android/app/src/main/java/com/freetune/MicrophoneStreamModule.kt
package com.freetune

import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import kotlin.concurrent.thread
import android.util.Log
import android.view.WindowManager

class MicrophoneStreamModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {
    companion object {
        const val BUF_PER_SEC = 15
    }
    private var audioRecord: AudioRecord? = null
    @Volatile private var isRecording = false
    private var recordingThread: Thread? = null
    private val sampleRate = 44100
    private val windowSamples = sampleRate / BUF_PER_SEC
    // AudioRecord capacity is in bytes, while read(ShortArray, ...) counts PCM16 samples.
    private val bufferBytes = maxOf(
        windowSamples * Short.SIZE_BYTES,
        AudioRecord.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
    )
    private val pitchHistory = ArrayDeque<Float>() // история для сглаживания
    private var previousRms = 0.0
    private var pendingPitch = 0f
    private var missingFrames = 0
    private var harmonicCandidate = 0.0
    private var harmonicFrames = 0
    @Volatile private var targetNotes: List<NoteSpec> = emptyList()
    data class NoteSpec(
        val name: String,
        val octave: Int,
        val refFreq: Double,
        val thickness: Double?,
        val baseColor: List<Double>?
    )
    @ReactMethod
    fun setKeepAwake(enabled: Boolean) {
        reactContext.currentActivity?.runOnUiThread {
            val window = reactContext.currentActivity?.window ?: return@runOnUiThread
            if (enabled) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }
    override fun getName(): String = "MicrophoneStream"
    @ReactMethod
    fun setTargetNotes(notes: ReadableArray) {
        val list = mutableListOf<NoteSpec>()
        for (i in 0 until notes.size()) {
            val obj = notes.getMap(i) ?: continue
            val name = obj.getString("name") ?: continue
            val octave = obj.getInt("octave")
            val thickness = if (obj.hasKey("thickness")) obj.getDouble("thickness") else null
            val baseColor = if (obj.hasKey("baseColor")) {
                val arr = obj.getArray("baseColor") ?: continue
                List(arr.size()) { arr.getDouble(it) }
            } else null

            val midi = when (name) {
                "C" -> 0; "C#" -> 1; "D" -> 2; "D#" -> 3; "E" -> 4; "F" -> 5
                "F#" -> 6; "G" -> 7; "G#" -> 8; "A" -> 9; "A#" -> 10; "B" -> 11
                else -> 0
            } + (octave + 1) * 12
            val refFreq = 440.0 * Math.pow(2.0, (midi - 69) / 12.0)

            list.add(NoteSpec(name, octave, refFreq, thickness, baseColor))
        }
        targetNotes = list
    }

    private fun resetPitch() {
        pitchHistory.clear()
        previousRms = 0.0
        pendingPitch = 0f
        missingFrames = 0
        harmonicCandidate = 0.0
        harmonicFrames = 0
    }

    private fun smoothPitch(pitch: Float): Float {
        if (!pitch.isFinite() || pitch <= 0) {
            pendingPitch = 0f
            if (++missingFrames >= 3) resetPitch()
            return 0f
        }
        missingFrames = 0
        val previous = pitchHistory.firstOrNull()
        val cents = if (previous != null) 1200 * kotlin.math.log2(pitch / previous) else 0f
        if (previous == null || kotlin.math.abs(cents) >= 100) {
            val confirmed = pendingPitch > 0 && kotlin.math.abs(1200 * kotlin.math.log2(pitch / pendingPitch)) < 50
            if (!confirmed) {
                pendingPitch = pitch
                return previous ?: 0f
            }
        }
        pendingPitch = 0f
        val smoothed = if (previous == null || kotlin.math.abs(cents) >= 100) pitch
            else (previous * Math.pow(2.0, cents * 0.35 / 1200)).toFloat()
        pitchHistory.clear()
        pitchHistory.addLast(smoothed)
        return smoothed
    }
    private fun frequencyToNoteData(freq: Float): WritableMap {
        val map = Arguments.createMap()
        if (freq <= 20f || freq > 5000f || freq.isNaN() || freq.isInfinite()) {
            map.putString("note", "Silence")
            map.putDouble("pitch", 0.0)
            map.putDouble("refFreq", 0.0)
            map.putInt("octave", 0)
            map.putString("direction", "=")
            return map
        }
                // если список нот задан — ищем ближайшую из него
        val closest = targetNotes.minByOrNull { kotlin.math.abs(kotlin.math.log2(freq / it.refFreq)) }

        if (closest != null) {
            val cents = 1200 * kotlin.math.log2(freq / closest.refFreq)
            val direction = when {
                cents > 5 -> ">"
                cents < -5 -> "<"
                else -> "="
            }
            map.putString("note", closest.name)
            map.putDouble("pitch", freq.toDouble())
            map.putDouble("refFreq", closest.refFreq)
            map.putInt("octave", closest.octave)
            map.putString("direction", direction)
            closest.thickness?.let { map.putDouble("thickness", it) }
            closest.baseColor?.let {
                val arr = Arguments.createArray()
                it.forEach { d -> arr.pushDouble(d) }
                map.putArray("baseColor", arr)
            }
            return map
        }

        // если список пуст — стандартное вычисление
        val midiExact = 69 + 12 * Math.log(freq / 440.0) / Math.log(2.0)
        val midi = Math.round(midiExact).toInt()
        val noteNames = arrayOf("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
        val noteIndex = Math.floorMod(midi, 12)
        val note = noteNames[noteIndex]
        val octave = midi / 12 - 1
        val refFreq = 440.0 * Math.pow(2.0, (midi - 69) / 12.0)
        val cents = 1200 * kotlin.math.log2(freq / refFreq)
        val direction = when {
            cents > 5 -> ">"   // выше эталона
            cents < -5 -> "<"   // ниже эталона
            else -> "="                   // совпадает
        }
        map.putString("note", note)
        map.putDouble("pitch", freq.toDouble())
        map.putDouble("refFreq", refFreq)
        map.putInt("octave", octave)
        map.putString("direction", direction)
        return map
    }

    private fun estimatePitch(buffer: ShortArray, sampleRate: Int): Float {
        if (buffer.isEmpty() || sampleRate <= 0) return 0f
        val mean = buffer.average() / 32768.0
        val norm = DoubleArray(buffer.size) { buffer[it] / 32768.0 - mean }
        // Each lag uses overlapping windows of the same signal. Reuse their
        // energy instead of summing both windows again for every correlation.
        val energyPrefix = DoubleArray(norm.size + 1)
        for (i in norm.indices) energyPrefix[i + 1] = energyPrefix[i] + norm[i] * norm[i]
        val rms = Math.sqrt(energyPrefix[norm.size] / norm.size)
        if (rms < 0.003) return 0f
        val sustaining = previousRms > 0 && rms <= previousRms * 1.2
        previousRms = rms
        val minFreq = 32
        val maxFreq = 2500
        val minLag = maxOf(1, sampleRate / maxFreq)
        val maxLag = minOf(sampleRate / minFreq, buffer.size / 2 - 1)
        if (maxLag < minLag) return 0f
        val correlations = DoubleArray(maxLag + 2)
        fun normalized(lag: Int, dot: Double): Double {
            val leftEnergy = energyPrefix[norm.size - lag]
            val rightEnergy = energyPrefix[norm.size] - energyPrefix[lag]
            val energy = Math.sqrt(leftEnergy * rightEnergy)
            return if (energy > 0) dot / energy else 0.0
        }
        // Adjacent periods share the left input and accumulate in the same sample order.
        var lag = 0
        while (lag <= maxLag) {
            val end = norm.size - lag - 1
            var first = 0.0
            var second = 0.0
            for (i in 0 until end) {
                val sample = norm[i]
                first += sample * norm[i + lag]
                second += sample * norm[i + lag + 1]
            }
            first += norm[end] * norm[norm.lastIndex]
            correlations[lag] = normalized(lag, first)
            correlations[lag + 1] = normalized(lag + 1, second)
            lag += 2
        }
        if (lag == maxLag + 1) {
            var dot = 0.0
            for (i in 0 until norm.size - lag) dot += norm[i] * norm[i + lag]
            correlations[lag] = normalized(lag, dot)
        }
        val bestCorr = (minLag..maxLag).maxOf { correlations[it] }
        if (bestCorr < 0.6) return 0f
        // Relax peak selection for noisy/inharmonic strings without accepting clean overtones.
        val tolerance = maxOf(0.9, 1 - 4 * (1 - bestCorr))
        val peakThreshold = minOf(0.99, tolerance)
        // Noise can create local maxima on the initial zero-lag lobe, before any period.
        val firstZero = (1..maxLag).firstOrNull { correlations[it] <= 0.0 } ?: return 0f
        val peaks = (maxOf(minLag, firstZero + 1)..maxLag).filter {
            correlations[it] >= correlations[it - 1] &&
                correlations[it] > correlations[it + 1]
        }
        fun peakCorrelation(lag: Int): Double {
            val delta = correlations[lag - 1] - correlations[lag + 1]
            val curvature = correlations[lag - 1] - 2 * correlations[lag] + correlations[lag + 1]
            val shift = if (curvature != 0.0) (0.5 * delta / curvature).coerceIn(-0.5, 0.5) else 0.0
            return correlations[lag] - 0.25 * delta * shift
        }
        val firstLag = peaks.firstOrNull { correlations[it] >= bestCorr * peakThreshold } ?: return 0f
        // Keep the strongest peak in this positive lobe, not a ripple on its rising edge.
        val endLag = (firstLag..maxLag).firstOrNull { correlations[it] <= 0.0 } ?: (maxLag + 1)
        val bestLag = peaks.filter { it in firstLag until endLag }.maxBy { correlations[it] }
        fun frequency(lag: Int): Double {
            val left = correlations[lag - 1]
            val right = correlations[lag + 1]
            val curvature = left - 2 * correlations[lag] + right
            val shift = if (curvature != 0.0) (0.5 * (left - right) / curvature).coerceIn(-0.5, 0.5) else 0.0
            return sampleRate / (lag + shift)
        }
        fun amplitude(freq: Double): Double {
            var real = 0.0
            var imaginary = 0.0
            for (i in norm.indices) {
                val windowed = norm[i] * (0.5 - 0.5 * kotlin.math.cos(2 * Math.PI * i / (norm.size - 1)))
                val phase = 2 * Math.PI * freq * i / sampleRate
                real += windowed * kotlin.math.cos(phase)
                imaginary += windowed * kotlin.math.sin(phase)
            }
            return Math.sqrt(real * real + imaginary * imaginary)
        }
        var detected = frequency(bestLag)
        // Short candidate periods lose peak height on the integer sample grid.
        // Refine their correlation and require actual energy before correcting a subharmonic.
        val refined = peaks.firstOrNull { lag ->
            if (lag >= 64 || peakCorrelation(lag) < bestCorr * peakThreshold) false
            else {
                val candidate = frequency(lag)
                val ratio = candidate / detected
                val multiple = Math.round(ratio)
                multiple in 2..3 && kotlin.math.abs(1200 * kotlin.math.log2(ratio / multiple)) < 35 &&
                    amplitude(candidate) > amplitude(detected) * 4
            }
        }
        if (refined != null) detected = frequency(refined)
        // Two tones can correlate best at a shared period with no energy at its frequency.
        // Only refine a dominant sinusoid, preserving weak but audible fundamentals.
        val first = peaks.first()
        val bin = sampleRate.toDouble() / norm.size
        fun peakAt(freq: Double, center: Double): Double? {
            val left = amplitude(freq - bin)
            val right = amplitude(freq + bin)
            if (center <= maxOf(left, right)) return null
            return freq + bin * 2 * (right - left) / (left + 2 * center + right)
        }
        if (correlations[first] >= 0.6 && correlations[first] < 0.99) {
            val candidate = frequency(first)
            val peak = peakAt(candidate, amplitude(candidate))
            if (peak != null) {
                val strength = amplitude(peak)
                // Compare at the peak, since an adjacent tone can leak into the expected bin.
                if (4 * strength >= 0.9 * Math.sqrt(2.0) * rms * (norm.size - 1)) {
                    val lower = if (first == bestLag) 0.0 else amplitude(detected)
                    val fundamental = if (lower >= strength * 0.08) peakAt(detected, lower) else null
                    if (fundamental == null || kotlin.math.abs(1200 * kotlin.math.log2(fundamental / detected)) > 50)
                        detected = peak
                }
            }
        }
        // The lag tolerance can admit an overtone early. Only restore a longer period
        // when a separate fundamental agrees with it within the tuner's in-tune range.
        if (tolerance > peakThreshold && peakCorrelation(bestLag) < bestCorr * tolerance) {
            val full = peaks.firstOrNull { peakCorrelation(it) >= bestCorr * tolerance }
            if (full != null && full > bestLag) {
                val low = frequency(full)
                val center = amplitude(low)
                val precise = peakAt(low, center)
                if (precise != null && center >= amplitude(frequency(first)) * 0.08 &&
                    kotlin.math.abs(1200 * kotlin.math.log2(precise / low)) <= 5) detected = low
            }
        }
        harmonicFrames = if (harmonicCandidate > 0 && kotlin.math.abs(1200 * kotlin.math.log2(detected / harmonicCandidate)) < 50) harmonicFrames + 1 else 1
        harmonicCandidate = detected
        val previous = pitchHistory.firstOrNull()?.toDouble() ?: return detected.toFloat()
        val ratio = maxOf(detected, previous) / minOf(detected, previous)
        val harmonic = Math.round(ratio)
        if ((harmonicFrames > 10 && detected < previous && amplitude(detected) > amplitude(previous) * 0.08) || !sustaining || harmonic !in 2..12 || kotlin.math.abs(1200 * kotlin.math.log2(ratio / harmonic)) > 70) return detected.toFloat()
        val trackedLag = peaks.filter {
            correlations[it] >= maxOf(0.45, bestCorr * 0.5) &&
                kotlin.math.abs(1200 * kotlin.math.log2(frequency(it) / previous)) < 50
        }.maxByOrNull { correlations[it] } ?: return detected.toFloat()
        val candidate = frequency(trackedLag)
        // Low interference can shift the correlation peak away from the ringing string.
        val tracked = if (detected < candidate) {
            peakAt(candidate, amplitude(candidate))?.takeIf {
                kotlin.math.abs(1200 * kotlin.math.log2(it / previous)) < 50
            } ?: candidate
        } else candidate
        // Follow a measured peak, never substitute the previous frequency itself.
        val requiredSupport = if (detected < tracked) 1.25 else 0.08
        val support = amplitude(tracked)
        val required = amplitude(detected) * requiredSupport
        if (support > required) return tracked.toFloat()
        // On a decaying string the second partial can outlast the fundamental.
        // Odd partials still distinguish its period from a true octave change.
        if (detected > tracked && harmonic == 2L) {
            val third = amplitude(3 * tracked)
            val fifth = amplitude(5 * tracked)
            if (support * support + third * third + fifth * fifth > required * required)
                return tracked.toFloat()
        }
        return detected.toFloat()
    }
    @ReactMethod
    @Synchronized
    fun startRecording() {
        if (isRecording) return
        stopRecording()

        val recorder = try { AudioRecord(
            MediaRecorder.AudioSource.MIC,
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            bufferBytes
        ) } catch (error: SecurityException) {
            Log.e("MicrophoneStream", "Microphone permission is unavailable", error)
            return
        } catch (error: RuntimeException) {
            Log.e("MicrophoneStream", "Could not create microphone", error)
            return
        }

        try {
            recorder.startRecording()
        } catch (error: RuntimeException) {
            recorder.release()
            Log.e("MicrophoneStream", "Could not start microphone", error)
            return
        }
        audioRecord = recorder
        isRecording = true

        recordingThread = thread(start = false, name = "MicrophoneCapture") {
            try {
                val buffer = ShortArray(windowSamples)

                while (isRecording) {
                    val read = recorder.read(buffer, 0, buffer.size)
                    if (!isRecording) break
                    if (read <= 0) {
                        Log.e("MicrophoneStream", "Audio read failed: $read")
                        break
                    }

                    // вычисляем RMS
                    var sumSquares = 0.0
                    for (i in 0 until read) {
                        val normalized = buffer[i] / 32768.0
                        sumSquares += normalized * normalized
                    }
                    val rms = Math.sqrt(sumSquares / read)

                    if (rms < 0.003) {
                        val map = Arguments.createMap()
                        map.putString("note", "Silence")
                        map.putDouble("rms", rms)
                        map.putDouble("pitch", 0.0)
                        map.putDouble("refFreq", 0.0)
                        map.putInt("octave", 0)
                        map.putString("direction", "=")
                        sendEvent("onAudioBuffer", map)
                        resetPitch()
                        continue
                    }

                    // вычисляем pitch
                    val rawPitch = estimatePitch(if (read == buffer.size) buffer else buffer.copyOf(read), sampleRate)
                    val pitch = smoothPitch(rawPitch)
                    val noteData = frequencyToNoteData(pitch)

                    // формируем карту для отправки
                    val map = Arguments.createMap()
                    map.putDouble("rms", rms)
                    map.merge(noteData)
                    if (targetNotes.isEmpty()) {
                        val step = maxOf(1, minOf(read, 1024) / 256)
                        val samples = Arguments.createArray()
                        repeat(minOf(256, read / step)) { index ->
                            var value = 0.0
                            repeat(step) { value += buffer[index * step + it] / 32768.0 }
                            samples.pushDouble(value / step)
                        }
                        map.putArray("samples", samples)
                        map.putDouble("sampleRate", sampleRate.toDouble() / step)
                    }

                    sendEvent("onAudioBuffer", map)
                }
            } catch (error: RuntimeException) {
                Log.e("MicrophoneStream", "Microphone capture stopped", error)
            } finally {
                isRecording = false
            }
        }
        recordingThread?.start()
    }
    @ReactMethod
    @Synchronized
    fun stopRecording() {
        isRecording = false
        try {
            audioRecord?.stop()
        } catch (error: IllegalStateException) {
            Log.w("MicrophoneStream", "Microphone was already stopped", error)
        } finally {
            recordingThread?.join()
            recordingThread = null
            audioRecord?.release()
            audioRecord = null
            resetPitch()
        }
    }
    @ReactMethod
    @Synchronized
    fun restartRecording(promise: Promise) {
        try {
            stopRecording()
            startRecording()
            promise.resolve(isRecording)
        } catch (error: RuntimeException) {
            promise.reject("CaptureRestartFailed", error)
        }
    }
    @ReactMethod
    fun releaseRecorder() {
        stopRecording()
    }
    override fun invalidate() {
        stopRecording()
        super.invalidate()
    }
    @ReactMethod
    fun getSampleRate(promise: Promise) {
        promise.resolve(sampleRate)
    }
    @ReactMethod
    fun getBufPerSec(promise: Promise) {
        promise.resolve(BUF_PER_SEC)
    }
    private fun sendEvent(eventName: String, params: WritableMap?) {
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(eventName, params)
    }
    @ReactMethod
fun addListener(eventName: String) {
    // required for NativeEventEmitter
}

@ReactMethod
fun removeListeners(count: Int) {
    // required for NativeEventEmitter
}
}
