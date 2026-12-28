package com.freetune

import android.util.Base64
import com.facebook.react.bridge.ReadableMap
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.*

/** JS supplies the pitch, attack alignment and ordering. Round to Float after each
 * addition, then truncate to PCM16 exactly as the JS and iOS renderers do. */
internal object GuitarRender {
    private const val MAX_STRING_FRAMES = 176400
    private class Strings(val session: Double) {
        val data = arrayOfNulls<ShortArray>(6)
    }

    // Only the serial instrument worker extends prefixes. A memory warning can
    // detach the whole cache without waiting for an in-flight render to finish.
    @Volatile private var strings: Strings? = null
    fun clear() { strings = null }

    private fun decode(encoded: String) = Base64.decode(encoded, Base64.NO_WRAP)
    private fun little(bytes: ByteArray) = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)

    private fun prefix(cache: Strings, index: Int, source: ReadableMap): ShortArray? {
        val start = source.getInt("start")
        val parts = source.getArray("parts") ?: return null
        val saved = cache.data[index]
        if (start !in 0..(saved?.size ?: 0)) return null
        if (parts.size() == 0) return if (start > 0) saved else null
        // Two concurrent JS preparations may upload the same prefix. Reuse
        // the overlap and copy just once when the requested prefix grows.
        var end = start
        val chunks = Array(parts.size()) { i ->
            val encoded = parts.getString(i) ?: return null
            if (encoded.length > 32768) return null
            val bytes = decode(encoded)
            if (bytes.isEmpty() || bytes.size % 2 != 0) return null
            end += bytes.size / 2
            if (end > MAX_STRING_FRAMES) return null
            bytes
        }
        if (saved != null && end <= saved.size) return saved
        val result = ShortArray(end)
        if (start > 0) saved!!.copyInto(result, endIndex = start)
        var pos = start
        for (bytes in chunks) {
            little(bytes).asShortBuffer().get(result, pos, bytes.size / 2)
            pos += bytes.size / 2
        }
        cache.data[index] = result
        return result
    }

    fun brush(plan: ReadableMap): String? {
        val rate = plan.getInt("rate")
        val frames = plan.getInt("frames")
        val voices = plan.getArray("voices") ?: return null
        val sources = plan.getArray("sources") ?: return null
        val texture = plan.getString("texture") ?: return null
        if (rate !in 8000..192000 || frames !in 1..rate * 5 || voices.size() !in 1..6 ||
            sources.size() !in 1..6 || texture.length > 16384) return null
        val session = plan.getDouble("session")
        val cache = strings?.takeIf { it.session == session } ?: Strings(session).also { strings = it }
        val input = arrayOfNulls<ShortArray>(6)
        for (i in 0 until sources.size()) {
            val source = sources.getMap(i) ?: return null
            val index = source.getInt("index")
            if (index !in input.indices) return null
            input[index] = prefix(cache, index, source) ?: return null
        }
        val attack = rate * if (texture.isEmpty()) 0.012 else 0.0015
        val release = rate * 0.16
        val mix = FloatArray(frames)
        for (v in 0 until voices.size()) {
            val voice = voices.getArray(v) ?: return null
            if (voice.size() != 6) return null
            val data = input.getOrNull(voice.getInt(0)) ?: return null
            val skip = voice.getInt(1)
            val offset = voice.getInt(2)
            val step = voice.getDouble(3)
            val length = voice.getInt(4)
            val gain = voice.getDouble(5)
            if (skip !in data.indices || offset !in mix.indices || length !in 0..frames - offset ||
                !step.isFinite() || step <= 0 || !gain.isFinite() || abs(gain) > 1 ||
                (length - 1) * step >= data.size - skip - 1) return null
            for (i in 0 until length) {
                val position = i * step
                val index = position.toInt()
                val fraction = position - index
                val sample = data[skip + index] * (1 - fraction) + data[skip + index + 1] * fraction
                val fadeIn = if (i < attack) 0.5 - 0.5 * cos(PI * i / attack) else 1.0
                val remaining = length - i
                val fadeOut = if (remaining < release) 0.5 - 0.5 * cos(PI * remaining / release) else 1.0
                mix[offset + i] = (mix[offset + i] + sample * fadeIn * fadeOut * gain).toFloat()
            }
        }
        var scale = 1.0
        if (texture.isNotEmpty()) {
            val bytes = decode(texture)
            if (bytes.isEmpty() || bytes.size % 4 != 0) return null
            val pick = little(bytes).asFloatBuffer()
            var peak = 0.0
            for (i in mix.indices) {
                val index = (i * 22050.0 / rate).toInt()
                val body = 0.6 + 0.4 * exp(-max(0.0, i.toDouble() / rate - 0.07) / 0.12)
                mix[i] = (mix[i] * body + if (index < pick.limit()) pick[index] else 0f).toFloat()
                peak = max(peak, abs(mix[i].toDouble()))
            }
            if (!peak.isFinite()) return null
            if (peak > 0) scale = min(1.6, 0.88 / peak) * if (plan.getBoolean("up")) 0.8 else 1.0
        }
        val wave = instrumentWave(frames, rate)
        for (sample in mix) wave.putShort(((sample * scale).coerceIn(-1.0, 1.0) * 32767).toInt().toShort())
        return Base64.encodeToString(wave.array(), Base64.NO_WRAP)
    }

    private class Voice(val rate: Int, val pcm: ShortArray)

    private fun voice(wave: String): Voice? {
        if (wave.length !in 35..8_000_003) return null
        if (wave.startsWith("fw:")) {
            val info = little(decode(wave.substring(3, 35)))
            if (info.capacity() != 24) return null
            val rate = info.order(ByteOrder.BIG_ENDIAN).getInt(18) ushr 12
            return Voice(rate, BundledFlac.decode(wave.substring(3), rate))
        }
        val bytes = decode(wave)
        if (bytes.size < 46 || bytes.size % 2 != 0) return null
        val data = little(bytes)
        val rate = data.getInt(24)
        if (rate !in 1..192000 || data.getInt(0) != 0x46464952 || data.getInt(4) != bytes.size - 8 ||
            data.getInt(8) != 0x45564157 || data.getInt(12) != 0x20746d66 || data.getInt(16) != 16 ||
            data.getInt(20) != 0x00010001 || data.getInt(28) != rate * 2 || data.getInt(32) != 0x00100002 ||
            data.getInt(36) != 0x61746164 || data.getInt(40) != bytes.size - 44) return null
        val pcm = ShortArray((bytes.size - 44) / 2)
        data.position(44)
        data.asShortBuffer().get(pcm)
        return Voice(rate, pcm)
    }

    fun take(plan: ReadableMap): String? {
        val rate = plan.getInt("rate")
        val frames = plan.getInt("frames")
        val waves = plan.getArray("waves") ?: return null
        val events = plan.getArray("events") ?: return null
        if (rate !in 1..192000 || frames !in 1..120 * rate || events.size() !in 1..8192 ||
            waves.size() !in 1..events.size()) return null
        val uses = IntArray(waves.size())
        for (i in 0 until events.size()) {
            val event = events.getArray(i) ?: return null
            if (event.size() != 4) return null
            val index = event.getInt(0)
            val start = event.getInt(1)
            val end = event.getInt(2)
            if (index !in uses.indices || start !in 0..frames || end !in start..frames ||
                index.toDouble() != event.getDouble(0) || start.toDouble() != event.getDouble(1) ||
                end.toDouble() != event.getDouble(2) || !event.getDouble(3).isFinite()) return null
            uses[index]++
        }
        val mix = FloatArray(frames)
        val cache = arrayOfNulls<Voice>(waves.size())
        val fadeFrames = max(1, (rate * 0.016).roundToInt())
        for (e in 0 until events.size()) {
            val event = events.getArray(e) ?: return null
            val key = event.getInt(0)
            val start = event.getInt(1)
            val duration = event.getInt(2) - start
            val gain = event.getDouble(3)
            val source = cache[key] ?: voice(waves.getString(key) ?: return null) ?: return null
            cache[key] = if (--uses[key] == 0) null else source
            val data = source.pcm
            val ratio = source.rate.toDouble() / rate
            val length = min(duration, ceil(data.size / ratio).toInt())
            var i = 0
            if (source.rate == rate) {
                val direct = min(length, duration - fadeFrames)
                while (i < direct) {
                    mix[start + i] = (mix[start + i] + data[i] * gain / 32768).toFloat()
                    i++
                }
            }
            while (i < length) {
                val fade = min(1.0, (duration - i - 1).toDouble() / fadeFrames)
                val position = i * ratio
                val frame = position.toInt()
                val a = data[frame]
                val b = data[min(frame + 1, data.lastIndex)]
                val value = a + (b - a) * (position - frame)
                mix[start + i] = (mix[start + i] + value * gain * fade / 32768).toFloat()
                i++
            }
        }
        var peak = 1.0
        for (sample in mix) peak = max(peak, abs(sample.toDouble()))
        if (!peak.isFinite()) return null
        val scale = 32767 / peak
        val wave = instrumentWave(frames, rate)
        for (sample in mix) wave.putShort((sample * scale).toInt().toShort())
        return Base64.encodeToString(wave.array(), Base64.NO_WRAP)
    }
}
