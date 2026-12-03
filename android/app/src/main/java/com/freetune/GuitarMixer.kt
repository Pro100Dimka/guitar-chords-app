package com.freetune

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import java.nio.ByteBuffer
import java.nio.ByteOrder

// Cached voices own PCM only. All sounding guitar voices share one hardware track.
internal class GuitarMix(val rate: Int) {
    val lock = Object()
    private val voices = ArrayList<GuitarVoice>(14)

    fun play(voice: GuitarVoice) = synchronized(lock) {
        voices.remove(voice)
        // Six strings, one preview and at most one release tail per voice.
        while (voices.size >= 14) {
            val tail = voices.firstOrNull { it.fading } ?: voices.first()
            voices.remove(tail)
            tail.finished = true
        }
        voice.position = 0.0
        voice.finished = false
        voice.fadeFrames = -1
        voices.add(voice)
        lock.notifyAll()
    }

    fun sounding() = synchronized(lock) { voices.isNotEmpty() }

    fun clear() = synchronized(lock) {
        voices.forEach { it.finished = true }
        voices.clear()
    }

    fun render(output: ShortArray) = synchronized(lock) {
        for (frame in 0 until output.size / 2) {
            var left = 0.0
            var right = 0.0
            for (voiceIndex in voices.indices) {
                val voice = voices[voiceIndex]
                if (voice.finished) continue
                val at = voice.position.toInt()
                if (at >= voice.frames || voice.fadeFrames == 0) {
                    voice.finished = true
                    continue
                }
                val next = minOf(at + 1, voice.frames - 1)
                val fraction = voice.position - at
                val gain = voice.gain * if (voice.fading) voice.fadeFrames.toDouble() / voice.fadeLength else 1.0
                fun sample(channel: Int): Double {
                    val a = voice.pcm.getShort(44 + (at * voice.channels + channel) * 2).toDouble()
                    val b = voice.pcm.getShort(44 + (next * voice.channels + channel) * 2).toDouble()
                    return (a + (b - a) * fraction) * gain
                }
                left += sample(0)
                right += sample(voice.channels - 1)
                voice.position += voice.rate.toDouble() / rate
                if (voice.fading) voice.fadeFrames--
            }
            output[frame * 2] = left.toInt().coerceIn(-32768, 32767).toShort()
            output[frame * 2 + 1] = right.toInt().coerceIn(-32768, 32767).toShort()
        }
        voices.removeAll { it.finished }
    }
}

internal class GuitarVoice(private val mix: GuitarMix, bytes: ByteArray) {
    val pcm: ByteBuffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    val rate: Int
    val channels: Int
    val frames: Int
    val fadeLength = maxOf(1, mix.rate * 16 / 1000)
    var position = 0.0
    var gain = 1f
    var fadeFrames = -1
    var finished = true
    val fading get() = fadeFrames >= 0

    init {
        require(bytes.size > 44)
        rate = pcm.getInt(24)
        channels = pcm.getShort(22).toInt()
        require(rate in 8000..192000 && channels in listOf(1, 2) && pcm.getShort(34).toInt() == 16)
        require((bytes.size - 44) % (channels * 2) == 0)
        frames = (bytes.size - 44) / (channels * 2)
    }

    fun setVolume(volume: Float) = synchronized(mix.lock) { gain = volume.coerceIn(0f, 1f) }
    fun play() = mix.play(this)
    fun release() = synchronized(mix.lock) { finished = true }
    fun fade() = synchronized(mix.lock) { if (!fading) fadeFrames = fadeLength }
}

internal class GuitarMixer(private val rate: Int, requestedBurst: Int) {
    private val burst = requestedBurst.coerceIn(64, 4096)
    private var bufferFrames = burst * 2
    private val mix = GuitarMix(rate)
    @Volatile private var closed = false
    @Volatile private var track: AudioTrack? = null
    private var thread: Thread? = null

    fun prepare(bytes: ByteArray): GuitarVoice {
        val voice = GuitarVoice(mix, bytes)
        synchronized(mix.lock) {
            check(!closed)
            if (track == null) track = createTrack()
            if (thread == null) {
                thread = Thread({ pump() }, "GuitarAudio").apply { start() }
            }
        }
        return voice
    }

    private fun createTrack(): AudioTrack {
        val minimum = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT)
        check(minimum > 0)
        val output = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_GAME).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build())
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(maxOf(minimum, burst * 8 * 4))
            .apply { if (android.os.Build.VERSION.SDK_INT >= 26) setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY) }
            .build()
        try {
            resizeBuffer(output)
            return output
        } catch (error: Exception) { output.release(); throw error }
    }

    private fun resizeBuffer(output: AudioTrack, frames: Int = bufferFrames) {
        val actual = output.setBufferSizeInFrames(frames)
        check(actual > 0)
        bufferFrames = actual
    }

    private fun pump() {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_AUDIO)
        val buffer = ShortArray(burst * 2)
        try {
            while (!closed) {
                synchronized(mix.lock) {
                    while (!closed && !mix.sounding()) mix.lock.wait()
                }
                if (closed) break
                try {
                    var output = synchronized(mix.lock) { track ?: createTrack().also { track = it } }
                    output.play()
                    resizeBuffer(output)
                    var silentFrames = 0
                    var underruns = output.underrunCount
                    while (!closed) {
                        mix.render(buffer)
                        var offset = 0
                        var recovered = false
                        while (offset < buffer.size && !closed) {
                            val written = output.write(buffer, offset, buffer.size - offset, AudioTrack.WRITE_BLOCKING)
                            if (written == AudioTrack.ERROR_DEAD_OBJECT && !recovered && !closed) {
                                synchronized(mix.lock) {
                                    output.release()
                                    track = null
                                    output = createTrack().also { track = it }
                                }
                                output.play()
                                resizeBuffer(output)
                                underruns = output.underrunCount
                                recovered = true
                            } else {
                                check(written > 0) { "Guitar output failed: $written" }
                                offset += written
                            }
                        }
                        if (closed) break
                        // AudioTrack may restore itself after a route change without
                        // returning ERROR_DEAD_OBJECT, resetting its effective size.
                        if (output.bufferSizeInFrames != bufferFrames) resizeBuffer(output)
                        val currentUnderruns = output.underrunCount
                        if (currentUnderruns > underruns) {
                            resizeBuffer(output, minOf(output.bufferCapacityInFrames, bufferFrames + burst))
                            underruns = currentUnderruns
                        }
                        silentFrames = if (mix.sounding()) 0 else silentFrames + burst
                        // Drain the last audible block before parking the worker.
                        if (silentFrames > output.bufferSizeInFrames + burst) {
                            val idle = synchronized(mix.lock) {
                                if (mix.sounding()) false else {
                                    output.pause()
                                    output.flush()
                                    true
                                }
                            }
                            if (idle) break
                        }
                    }
                } catch (_: Exception) {
                    synchronized(mix.lock) {
                        mix.clear()
                        runCatching { track?.release() }
                        track = null
                    }
                }
            }
        } finally {
            synchronized(mix.lock) {
                mix.clear()
                track?.release()
                track = null
            }
        }
    }

    fun close() {
        closed = true
        synchronized(mix.lock) { mix.clear(); mix.lock.notifyAll() }
        // Wake a blocking write; the worker alone owns release().
        runCatching { track?.pause() }
    }
}
