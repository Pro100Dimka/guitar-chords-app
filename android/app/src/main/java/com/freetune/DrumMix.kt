package com.freetune

import android.util.Base64
import com.facebook.react.bridge.ReadableMap
import java.nio.ByteBuffer
import java.nio.ByteOrder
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

    fun mix(plan: ReadableMap, cancelled: () -> Boolean): String? {
        if (cancelled()) return null
        val frames = plan.getInt("frames")
        val rate = plan.getInt("rate")
        val sources = plan.getArray("samples") ?: return null
        val events = plan.getArray("events") ?: return null
        if (frames !in 1..2_990_000 || rate !in 1..48000 ||
            sources.size() !in 1..16 || events.size() !in 1..8192) return null
        val samples = arrayOfNulls<Sample>(sources.size())
        val fade = (rate * 0.025).roundToInt()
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
            val pcm = source.pcm
            val converted = source.converted
            val close = if (closure < 0) source.size else minOf(closure, source.size)
            val length = minOf(source.size, close + fade)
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
                } else {
                    while (i < dry) {
                        mix[target] = (mix[target] + pcm!![i++] * gain).toFloat()
                        target++
                    }
                }
                while (i < end) {
                    val cosine = cos((i - close) * PI / (2.0 * fade))
                    val value = converted?.get(i) ?: pcm!![i].toFloat()
                    mix[target] = (mix[target] + value * (cosine * cosine) * gain).toFloat()
                    target++
                    i++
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
        return Base64.encodeToString(wave, Base64.NO_WRAP).takeUnless { cancelled() }
    }
}
