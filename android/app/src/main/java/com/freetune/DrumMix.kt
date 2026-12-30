package com.freetune

import android.util.Base64
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.roundToInt

// Signed 16-bit PCM, ready to append samples straight into the final WAV.
internal fun instrumentWave(frames: Int, rate: Int, channels: Int = 1): ByteBuffer {
    require(frames in 1..24_000_000 && rate in 1..192000 && channels in 1..2)
    val bytes = frames * channels * 2
    return ByteBuffer.allocate(44 + bytes).order(ByteOrder.LITTLE_ENDIAN).apply {
        putInt(0x46464952).putInt(bytes + 36).putInt(0x45564157) // RIFF, WAVE
        putInt(0x20746d66).putInt(16).putShort(1).putShort(channels.toShort())
        putInt(rate).putInt(rate * channels * 2).putShort((channels * 2).toShort()).putShort(16)
        putInt(0x61746164).putInt(bytes)
    }
}

internal object DrumMix {
    private const val BLOCK = 16384

    // Keep 48 kHz cymbals in their original short buffers. Resample other
    // recordings just once per loop, rounding interpolated values to Float32.
    private class Sample(val pcm: ShortArray?, val converted: FloatArray?) {
        val size = converted?.size ?: pcm!!.size
    }

    private fun sample(source: ReadableMap, rate: Int, cancelled: () -> Boolean): Sample? {
        val hz = source.getInt("rate")
        if (hz != 22050 && hz != 48000) return null
        val pcm = BundledFlac.decode(source.getString("data") ?: return null, hz)
        if (pcm.isEmpty() || cancelled()) return null
        if (rate == hz) return Sample(pcm, null)
        val stride = hz.toDouble() / rate
        val converted = FloatArray(ceil(pcm.size / stride).toInt())
        for (i in converted.indices) {
            if (i % BLOCK == 0 && cancelled()) return null
            val pos = i * stride
            val left = pos.toInt()
            val a = pcm[left]
            converted[i] = if (left == pcm.lastIndex) a.toFloat()
                else (a + (pcm[left + 1] - a) * (pos - left)).toFloat()
        }
        return Sample(null, converted)
    }

    // Include the ordered hits, exact gains and actual sample contents. A
    // different kit or a changed arrangement must not reuse the previous loop.
    private fun cacheKey(frames: Int, rate: Int, sources: ReadableArray, events: ReadableArray): ByteArray? {
        val digest = MessageDigest.getInstance("SHA-256")
        val fields = ByteBuffer.allocate(16 + sources.size() * 36 + events.size() * 20)
        fields.putInt(frames).putInt(rate).putInt(sources.size()).putInt(events.size())
        for (i in 0 until sources.size()) {
            val source = sources.getMap(i) ?: return null
            val data = source.getString("data") ?: return null
            if (data.length !in 1..8_000_000) return null
            fields.putInt(source.getInt("rate")).put(digest.digest(data.toByteArray()))
        }
        for (i in 0 until events.size()) {
            val event = events.getArray(i) ?: return null
            if (event.size() != 4) return null
            fields.putInt(event.getInt(0)).putInt(event.getInt(1)).putInt(event.getInt(2)).putDouble(event.getDouble(3))
        }
        return digest.digest(fields.array())
    }

    private fun cached(file: File, key: ByteArray, size: Int): ByteArray? {
        if (file.length() != size + 64L) return null
        file.inputStream().buffered().use { stream ->
            val input = java.io.DataInputStream(stream)
            val header = ByteArray(32)
            input.readFully(header)
            if (!header.contentEquals(key)) return null
            input.readFully(header)
            val wave = ByteArray(size)
            input.readFully(wave)
            return wave.takeIf { checksum(key, it).contentEquals(header) }
        }
    }

    private fun checksum(key: ByteArray, wave: ByteArray) =
        MessageDigest.getInstance("SHA-256").apply { update(key) }.digest(wave)

    fun mix(plan: ReadableMap, cache: File? = null, cancelled: () -> Boolean): String? {
        if (cancelled()) return null
        val frames = plan.getInt("frames")
        val rate = plan.getInt("rate")
        val sources = plan.getArray("samples") ?: return null
        val events = plan.getArray("events") ?: return null
        if (frames !in 1..2_990_000 || rate !in 1..48000 ||
            sources.size() !in 1..16 || events.size() !in 1..8192) return null
        val key = if (cache != null) cacheKey(frames, rate, sources, events) else null
        if (cache != null && key != null) {
            val wave = try { cached(cache, key, 44 + frames * 2) } catch (_: IOException) { null }
            if (cancelled()) return null
            if (wave != null) return Base64.encodeToString(wave, Base64.NO_WRAP).takeUnless { cancelled() }
        }
        val samples = arrayOfNulls<Sample>(sources.size())
        val fade = (rate * 0.025).roundToInt()
        // Closures share the same envelope, including across loop boundaries.
        var envelope: DoubleArray? = null
        val mix = FloatArray(frames)
        for (h in 0 until events.size()) {
            if (cancelled()) return null
            val event = events.getArray(h) ?: return null
            if (event.size() != 4) return null
            val index = event.getInt(0)
            var target = event.getInt(1)
            val closure = event.getInt(2)
            val gain = event.getDouble(3)
            if (index !in samples.indices || target !in 0..frames || closure < -1 || !gain.isFinite()) return null
            val source = samples[index] ?: sample(sources.getMap(index) ?: return null, rate, cancelled)
                ?.also { samples[index] = it } ?: return null
            val converted = source.converted
            val close = if (closure < 0) source.size else minOf(closure, source.size)
            val length = minOf(source.size, close + fade)
            val tail = if (length > close) {
                envelope ?: DoubleArray(fade) { j ->
                    val cosine = cos(j * PI / (2.0 * fade))
                    cosine * cosine
                }.also { envelope = it }
            } else null
            var i = 0
            while (i < length) {
                if (cancelled()) return null
                if (target == frames) target = 0
                val end = minOf(length, i + frames - target, i + BLOCK)
                val dry = minOf(end, close)
                // As on iOS and JS, apply gain in double precision and round
                // to Float32 after every addition, in the supplied hit order.
                if (converted != null) {
                    while (i < dry) {
                        mix[target] = (mix[target] + converted[i++] * gain).toFloat()
                        target++
                    }
                    if (tail != null) while (i < end) {
                        mix[target] = (mix[target] + converted[i] * tail[i - close] * gain).toFloat()
                        target++
                        i++
                    }
                } else {
                    // Validate the buffer once per block, outside the sample loop.
                    val pcm = source.pcm ?: return null
                    while (i < dry) {
                        mix[target] = (mix[target] + pcm[i++] * gain).toFloat()
                        target++
                    }
                    if (tail != null) while (i < end) {
                        mix[target] = (mix[target] + pcm[i] * tail[i - close] * gain).toFloat()
                        target++
                        i++
                    }
                }
            }
        }
        var peak = 32767f
        for (i in mix.indices) {
            if (i % BLOCK == 0 && cancelled()) return null
            peak = maxOf(peak, abs(mix[i]))
        }
        if (!peak.isFinite()) return null
        val scale = 32767.0 / peak
        val wave = instrumentWave(frames, rate).array()
        var offset = 44
        for (i in mix.indices) {
            if (i % BLOCK == 0 && cancelled()) return null
            val value = (mix[i] * scale).roundToInt()
            wave[offset++] = value.toByte()
            wave[offset++] = (value shr 8).toByte()
        }
        if (cancelled()) return null
        if (cache != null && key != null) {
            try {
                cache.outputStream().use {
                    it.write(key)
                    it.write(checksum(key, wave))
                    it.write(wave)
                }
            } catch (_: IOException) {
                // Full or reclaimed cache storage cannot prevent live playback.
            }
        }
        return Base64.encodeToString(wave, Base64.NO_WRAP).takeUnless { cancelled() }
    }
}
