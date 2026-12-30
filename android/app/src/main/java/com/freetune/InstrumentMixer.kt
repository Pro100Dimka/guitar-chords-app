package com.freetune

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

internal class InstrumentMixer(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    override fun getName() = "InstrumentMixer"

    // Long exports must not queue ahead of live instrument preparation.
    private fun worker(capacity: Int) = ThreadPoolExecutor(
        1, 1, 15, TimeUnit.SECONDS, ArrayBlockingQueue(capacity)
    ).apply { allowCoreThreadTimeOut(true) }
    private val live = worker(8)
    private val exports = worker(1)
    private val drums = ConcurrentHashMap.newKeySet<String>()
    // Only the first completed loop of a session is a startup candidate.
    // Never rewrite the disk cache for every drag of the tempo wheel.
    private var startupLoop = true

    private fun submit(queue: ThreadPoolExecutor, promise: Promise, key: String? = null, render: () -> String?) {
        try {
            queue.execute {
                val result = try {
                    if (queue.isShutdown) null else render()
                } catch (_: Exception) {
                    // A missing prefix or unsupported sample uses the JS renderer.
                    null
                } finally {
                    if (key != null) drums.remove(key)
                }
                if (!queue.isShutdown) promise.resolve(result)
            }
        } catch (_: RejectedExecutionException) {
            if (key != null) drums.remove(key)
            promise.resolve(null)
        }
    }

    @ReactMethod fun mixDrums(key: String, plan: ReadableMap, promise: Promise) {
        drums.add(key)
        submit(live, promise, key) {
            val file = if (startupLoop) reactApplicationContext.cacheDir?.resolve("drum-start-v1") else null
            DrumMix.mix(plan, file) { !drums.contains(key) }?.also { startupLoop = false }
        }
    }

    @ReactMethod fun cancelDrums(key: String) { drums.remove(key) }
    @ReactMethod fun mixBrush(plan: ReadableMap, promise: Promise) {
        submit(live, promise) { GuitarRender.brush(plan) }
    }
    @ReactMethod fun mixTake(plan: ReadableMap, promise: Promise) {
        submit(exports, promise) { GuitarRender.take(plan) }
    }
    override fun invalidate() {
        drums.clear()
        live.shutdownNow()
        exports.shutdownNow()
        GuitarRender.clear()
        super.invalidate()
    }
}

// Decode on the existing sampler worker, preserving the pitched WAV rate.
internal fun instrumentSample(wave: String): ByteArray {
    val drum = wave.startsWith("drum-flac:")
    val stroke = wave.startsWith("fw:")
    if (!drum && !stroke && !wave.startsWith("bass-flac:"))
        return android.util.Base64.decode(wave, android.util.Base64.DEFAULT)
    val channels = if (drum || stroke) 1 else 2
    val parts = wave.split(':', limit = 4)
    val rate = if (stroke) 22050 else parts[1].toInt()
    val gain = if (stroke) 1.0 else parts[2].toDouble()
    require(rate in 8000..192000 && gain.isFinite() && gain >= 0)
    val samples = BundledFlac.decode(parts.last(), if (channels == 2) 48000 else rate, channels)
    val unit = if (drum) 100.0 else 1.0
    if (gain != unit) for (i in samples.indices) {
        samples[i] = (samples[i] * gain / unit).roundToInt().coerceIn(-32768, 32767).toShort()
    }
    val buffer = instrumentWave(samples.size / channels, rate, channels)
    buffer.asShortBuffer().put(samples)
    return buffer.array()
}
