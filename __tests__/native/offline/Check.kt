package com.freetune

import android.content.ContentResolver
import android.content.res.AssetFileDescriptor
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

private class Result : Promise {
    val done = CountDownLatch(1)
    var code: String? = null
    var resolved = false
    override fun resolve(value: Any?) { resolved = true; done.countDown() }
    override fun reject(code: String, message: String?, cause: Throwable?) { this.code = code; done.countDown() }
    fun await(seconds: Long = 2): Result { check(done.await(seconds, TimeUnit.SECONDS)); return this }
}

private fun checkCancellation() {
    val module = OfflineChordAnalysisModule(ReactApplicationContext())
    val gates = listOf(CountDownLatch(1), CountDownLatch(1))
    try {
        val remote = Result()
        module.analyzeFile("https://example.com/song.mp3", remote)
        check(remote.await().code == "FileUnavailable")
        for (gate in gates) {
            ContentResolver.gates.add(gate)
            val pending = Result()
            module.analyzeFile("content://provider/song", pending)
            check(ContentResolver.opened.poll(2, TimeUnit.SECONDS) === gate)
            val concurrent = Result()
            module.analyzeFile("file:///another.wav", concurrent)
            check(concurrent.await().code == "Busy")
            val cancelled = Result()
            val started = System.nanoTime()
            module.cancel(cancelled)
            check(cancelled.await(1).resolved)
            check(pending.await(1).code == "Cancelled" && !pending.resolved)
            check(System.nanoTime() - started < 1_000_000_000L)
            check(gate.count == 1L) { "Cancellation waited for the blocked provider" }
        }
        val pool = module.javaClass.getDeclaredField("fileWorkers").apply { isAccessible = true }.get(module) as ThreadPoolExecutor
        check(pool.poolSize == 2)
        val saturated = Result()
        module.analyzeFile("content://provider/third", saturated)
        check(saturated.await(3).code == "Busy")
        check(pool.poolSize == 2 && pool.queue.isEmpty()) { "Blocked providers grew the worker/queue count" }
        gates.forEach { it.countDown() }
        repeat(2) { check(AssetFileDescriptor.closed.poll(2, TimeUnit.SECONDS) == true) }
        val retry = Result()
        module.analyzeFile("file:///missing.wav", retry)
        check(retry.await().code == "FileUnavailable") { "Old provider blocked retry or published a result" }
        module.invalidate()
        val invalidated = Result()
        module.analyzeFile("file:///missing.wav", invalidated)
        check(invalidated.await().code == "AnalysisUnsupported")
    } finally {
        gates.forEach { it.countDown() }
        module.invalidate()
    }
}

private fun checkNoteEventMapping() {
    val mapper = OfflineChordAnalysisModule.Companion.javaClass
        .getDeclaredMethod("chordResult", JSONObject::class.java).apply { isAccessible = true }
    val event = JSONObject(mapOf(
        "start" to 0.25, "end" to 0.5, "midi" to 64,
        "noteEvidence" to 0.8, "onsetEvidence" to 0.9
    ))
    val input = JSONObject(mapOf(
        "engine" to "chroma-v2", "duration" to 2.0,
        "noteEventsVersion" to 1, "noteEventsLimit" to 24000,
        "noteEventsTruncated" to true, "noteEventsCoverageEnd" to 0.7,
        "noteEvents" to JSONArray(listOf(event))
    ))
    val mapped = mapper.invoke(OfflineChordAnalysisModule.Companion, input) as WritableMap
    check(mapped.values["noteEventsVersion"] == 1)
    check(mapped.values["noteEventsLimit"] == 24000)
    check(mapped.values["noteEventsTruncated"] == true)
    check(mapped.values["noteEventsCoverageEnd"] == 0.7)
    val notes = (mapped.values["noteEvents"] as WritableArray).values
    check(notes.size == 1)
    check(notes[0].values == mapOf(
        "start" to 0.25, "end" to 0.5, "midi" to 64,
        "noteEvidence" to 0.8, "onsetEvidence" to 0.9
    ))
    val legacy = mapper.invoke(OfflineChordAnalysisModule.Companion, JSONObject()) as WritableMap
    check(!legacy.values.containsKey("noteEvents")) { "Unavailable legacy notes became a silent take" }
}

private fun resampleInput(rate: Int, input: DoubleArray, chunks: IntArray = intArrayOf(4096)): ShortArray {
    val output = mutableListOf<Short>()
    val batches = mutableListOf<Int>()
    val stream = ChordPcmStream(rate) { samples, count ->
        check(count in 1..4096)
        batches.add(count)
        output.addAll(samples.take(count))
    }
    var offset = 0
    var chunk = 0
    while (offset < input.size) {
        val end = minOf(input.size, offset + chunks[chunk++ % chunks.size])
        for (frame in offset until end) stream.append(input[frame])
        offset = end
    }
    stream.finish()
    check(output.size.toLong() == input.size.toLong() * 16000L / rate)
    check(stream.outputFrames == output.size.toLong())
    check(batches.dropLast(1).all { it == 4096 })
    return output.toShortArray()
}

private fun middleRms(samples: ShortArray): Double {
    // Exclude filter boundaries; these fixtures contain 0.25 s of audio.
    var energy = 0.0
    for (index in 400 until samples.size - 400) {
        val value = samples[index].toDouble()
        energy += value * value
    }
    return sqrt(energy / (samples.size - 800))
}

private fun checkResampling() {
    for (rate in listOf(8000, 16000, 22050, 44100, 48000, 96000, 192000, 384000)) {
        val input = DoubleArray(rate / 40 + 7) { sin(2 * PI * 440 * it / rate) * 12000 }
        check(resampleInput(rate, input).max() > 10000)
    }
    for (rate in listOf(8000, 44100, 48000)) {
        val input = DoubleArray(rate / 3 + 7) { ((it * 7919L + 12345) % 50021 - 25010).toDouble() }
        val whole = resampleInput(rate, input, intArrayOf(input.size))
        val chunks = resampleInput(rate, input, intArrayOf(1, 17, 4096, 3, 97))
        check(whole.contentEquals(chunks)) { "Input chunk boundaries changed PCM at $rate Hz" }
    }
    for (rate in listOf(44100, 48000, 96000)) {
        for (frequency in listOf(14000, 15000, 18000)) {
            val input = DoubleArray(rate / 4) { sin(2 * PI * frequency * it / rate) * 12000 }
            check(middleRms(resampleInput(rate, input)) < 2.0) {
                "$frequency Hz source leaked an alias into 16 kHz PCM at source rate $rate"
            }
        }
        for (frequency in listOf(3000, 7000)) {
            val input = DoubleArray(rate / 4) { sin(2 * PI * frequency * it / rate) * 12000 }
            val gain = middleRms(resampleInput(rate, input)) / (12000 / sqrt(2.0))
            check(abs(gain - 1.0) < 0.002) { "Passband amplitude changed at $frequency Hz/$rate" }
        }
    }
    val integers = DoubleArray(10017) { ((it * 7919L) % 65536 - 32768).toDouble() }
    val identity = resampleInput(16000, integers, intArrayOf(1, 4096, 7))
    check(identity.indices.all { identity[it].toInt() == integers[it].toInt() })
    check(resampleInput(16000, doubleArrayOf(-0.5, 0.5, -32768.8, 32767.8))
        .contentEquals(shortArrayOf(0, 1, -32768, 32767)))
    for (rate in listOf(8000, 44100, 48000, 384000)) {
        val length = rate / 50
        for (position in listOf(0, length / 2 + 1, length - 1)) {
            val input = DoubleArray(length).apply { this[position] = 12000.0 }
            val output = resampleInput(rate, input, intArrayOf(37, 4096, 1))
            val peak = output.indices.maxByOrNull { abs(output[it].toInt()) }!!
            val expected = minOf(output.lastIndex, (position * 16000.0 / rate).roundToInt())
            check(output[peak].toInt() != 0 && abs(peak - expected) <= 1) {
                "Impulse timing moved at $rate Hz: expected $expected, found $peak"
            }
        }
    }
    val initial = ChordPcmStream(48000) { _, _ -> }
    initial.setRate(44100)
    initial.append(1.0)
    check(runCatching { initial.setRate(48000) }.exceptionOrNull()?.message == "UnsupportedAudio")
    initial.finish()
    val complete = initial.outputFrames
    initial.finish()
    check(initial.outputFrames == complete)
    check(runCatching { initial.append(0.0) }.exceptionOrNull()?.message == "AudioAnalysisFailed")
    val bounded = ChordPcmStream(8000) { _, _ -> }
    repeat(8000 * 900) { bounded.append(0.0) }
    bounded.finish()
    check(bounded.outputFrames == 14_400_000L)
    check(runCatching { bounded.append(0.0) }.exceptionOrNull()?.message == "AudioTooLong")
}

fun main() {
    checkResampling()
    checkCancellation()
    checkNoteEventMapping()
    println("Production Kotlin offline bridge passed: eight sample rates, exact durations, chunk invariance, alias rejection, passband gain, 16 kHz identity, boundary impulses and 15-minute cap; Busy, prompt blocked-provider cancellation, bounded workers, late cleanup, retry and invalidation; versioned note events with truncation coverage and legacy absence. Android/RN/provider stubs; no Android codec or Rust recognition quality claims.")
}
