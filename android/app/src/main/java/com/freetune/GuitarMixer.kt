package com.freetune

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.AudioTimestamp
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.PriorityQueue
import kotlin.math.abs
import kotlin.math.roundToLong
import kotlin.math.tanh

internal const val GUITAR_STRING_VOLUME = 0.22f
// Bound simultaneous PCM cursors, not the number of notated instruments.
private const val MAX_GUITAR_VOICES = 96
// Live brush samples are normalized to 88% of full scale before PCM rounding.
private const val BRUSH_PEAK = 0.88 * Short.MAX_VALUE + 0.5
private const val HEADROOM = Short.MAX_VALUE - BRUSH_PEAK

internal data class GuitarScoreNote(val string: Int, val atMs: Double, val endMs: Double, val pcm: ByteArray)

// Cached voices own PCM only. All sounding guitar voices share one hardware track.
internal class GuitarMix(val rate: Int, private val nanoTime: () -> Long = System::nanoTime) {
    val lock = Object()
    private val voices = ArrayList<GuitarVoice>(MAX_GUITAR_VOICES)

    // Index six belongs to the metronome, including its first directly played beat.
    private val strings = HashMap<Int, GuitarVoice>()
    private class Click(val cursors: Array<GuitarVoice>, val firstFrame: Double, val framesPerPulse: Double,
                        val division: Int, val pulsesPerBar: Int, val accent: Boolean, var phase: Int,
                        val impact: ((Float) -> Unit)?) {
        var count = 0L
        var nextFrame = firstFrame.roundToLong()
    }
    private var click: Click? = null
    private data class Event(val frame: Long, val attack: Boolean, val string: Int, val voice: GuitarVoice)
    private val events = PriorityQueue<Event> { a, b -> a.frame.compareTo(b.frame) }
    private var rendered = 0L
    private var session = 0.0
    private var canceledThrough = 0.0
    private var anchored = false
    private var originFrame = 0L
    private var receivedAt = 0L
    private var firstElapsed = 0.0
    private var reportedDelayMs = 0.0
    @Volatile var pendingPresentation = 0.0
        private set

    fun refreshPresentation() = synchronized(lock) {
        if (anchored && session > canceledThrough) pendingPresentation = session
    }

    fun presentationDelay(id: Double, written: Long, stamp: AudioTimestamp): Double? = synchronized(lock) {
        if (!anchored || session != id || id <= canceledThrough || stamp.framePosition !in 1..written)
            return@synchronized null
        // AudioTrack positions restart at flush. Translate the presented
        // frame into the mixer's continuous frame count and score epoch.
        val scoreFrame = rendered - written + stamp.framePosition - originFrame
        val elapsed = firstElapsed + (stamp.nanoTime - receivedAt) / 1e6
        val delay = elapsed - scoreFrame * 1000.0 / rate
        if (delay <= 0) return@synchronized null
        reportedDelayMs = delay
        pendingPresentation = 0.0
        delay
    }

    fun startClick(samples: Array<ByteArray>, gains: FloatArray, beatMs: Double, division: Int, beats: Int,
                   accent: Boolean, pulse: Double, delayMs: Double, impact: ((Float) -> Unit)?): Boolean {
        if (samples.size != 3 || gains.size != 3 || gains.any { it !in 0f..1f } ||
            beatMs !in 100.0..4000.0 || division !in 1..4 || beats !in 1..32 ||
            pulse !in 0.0..9e15 || pulse % 1.0 != 0.0 || delayMs !in 0.0..beatMs) return false
        // Alternate cursors share PCM and retain the 16 ms release on repeated attacks.
        val cursors = Array(6) { bank -> GuitarVoice(this, samples[bank % 3]).apply { gain = gains[bank % 3] } }
        return synchronized(lock) {
            stopClick()
            if (gains.any { it > 0 } || impact != null) {
                val pulsesPerBar = beats * division
                click = Click(cursors, rendered + delayMs * rate / 1000, rate * beatMs / (1000 * division),
                    division, pulsesPerBar, accent, (pulse.toLong() % pulsesPerBar).toInt(), impact)
                lock.notifyAll()
            }
            true
        }
    }

    fun stopClick() = synchronized(lock) {
        val previous = click
        click = null
        if (previous != null && previous.cursors.any { it === strings[6] }) stopString(6)
    }

    private fun emitClick(clock: Click) {
        val main = clock.phase % clock.division == 0
        val kind = if (!main) 0 else if (clock.accent && clock.phase == 0) 2 else 1
        val cursor = clock.cursors[kind + 3 * (clock.count % 2).toInt()]
        if (cursor.gain > 0) playString(6, cursor) else stopString(6)
        if (main) clock.impact?.invoke(if (kind == 2) 0.82f else 0.48f)
        clock.phase = (clock.phase + 1) % clock.pulsesPerBar
        clock.count++
        clock.nextFrame = (clock.firstFrame + clock.count * clock.framesPerPulse).roundToLong()
    }

    fun schedule(id: Double, elapsed: Double, notes: List<GuitarScoreNote>) {
        if (id !in 1.0..9e15 || id % 1 != 0.0 || elapsed !in 0.0..9e10 || notes.size > 256) return
        // Build independent cursors on the bridge thread, sharing the validated
        // cached PCM. Neither allocation nor sample lookup runs on the audio thread.
        val prepared = notes.mapNotNull { note ->
            if (note.string < 0 || note.string == 6 || !note.atMs.isFinite() || !note.endMs.isFinite() ||
                note.atMs < 0 || note.atMs > elapsed + 4100 || note.endMs <= elapsed || note.endMs <= note.atMs ||
                note.endMs - note.atMs > 60000) return@mapNotNull null
            note to GuitarVoice(this, note.pcm, scoreSession = id, scoreAtMs = note.atMs).apply { gain = GUITAR_STRING_VOLUME }
        }
        synchronized(lock) {
            if (id < session || id <= canceledThrough) return
            val received = nanoTime()
            if (id > session) {
                cancel(session)
                session = id
                receivedAt = received
                firstElapsed = elapsed
                reportedDelayMs = 0.0
                anchored = false
            }
            val nativeElapsed = firstElapsed + (received - receivedAt) / 1e6
            if (!anchored) {
                // Rendered frames stop advancing when AudioTrack parks during a
                // rest. Restore the same session clock on wake-up.
                originFrame = rendered - (nativeElapsed * rate / 1000).roundToLong()
            } else if (reportedDelayMs > 0 &&
                nativeElapsed - reportedDelayMs > (rendered - originFrame) * 1000.0 / rate) {
                // A blocked write can leave the track full. The last timestamp
                // cannot still be valid if it predicts audio not yet rendered.
                pendingPresentation = id
            }
            for ((note, voice) in prepared) {
                if (events.size >= 1024) break
                val start = originFrame + (note.atMs * rate / 1000).roundToLong()
                val end = originFrame + (note.endMs * rate / 1000).roundToLong()
                if (end <= rendered || note.endMs <= nativeElapsed) continue
                events.add(Event(maxOf(rendered, start), true, note.string, voice))
                events.add(Event(end, false, note.string, voice))
            }
            if (events.isNotEmpty()) {
                // A flushed AudioTrack needs a fresh timestamp even within the same session.
                if (!anchored) pendingPresentation = id
                anchored = true
                lock.notifyAll()
            }
        }
    }

    fun cancel(id: Double, keepAtMs: DoubleArray = doubleArrayOf()) = synchronized(lock) {
        if (id !in 0.0..9e15 || id % 1 != 0.0) return@synchronized
        canceledThrough = maxOf(canceledThrough, id)
        if (id != session) return@synchronized
        pendingPresentation = 0.0
        events.clear()
        for (index in strings.keys.toList()) {
            val voice = strings[index] ?: continue
            if (voice.scoreSession != id || !voice.nativeGate) continue
            // The transport can transfer a sounding gate when tempo changes.
            // The render cursor may already have attacked its successor, so
            // the string index alone is not enough to identify that voice.
            voice.nativeGate = false
            if (keepAtMs.getOrNull(index) != voice.scoreAtMs) stopString(index)
        }
    }

    fun releaseScoreString(id: Double, index: Int, atMs: Double) = synchronized(lock) {
        val voice = strings[index] ?: return@synchronized
        if (id > 0 && voice.scoreSession == id && !voice.nativeGate && voice.scoreAtMs == atMs)
            stopString(index)
    }

    fun pauseScore(id: Double): Boolean = synchronized(lock) {
        if (!anchored || id != session || id <= canceledThrough || click != null ||
            voices.any { !it.finished && it.scoreSession != id }) {
            // A pause before the first batch must still retire its session ID.
            cancel(id)
            return@synchronized false
        }
        stopScore()
        voices.removeAll { it.finished }
        park()
        true
    }

    fun stopScore() = synchronized(lock) {
        cancel(session)
        voices.forEach { if (it.scoreSession > 0) it.finished = true }
        strings.entries.removeAll { it.value.scoreSession > 0 }
    }

    fun park() = synchronized(lock) { anchored = false }

    fun stopString(index: Int) = synchronized(lock) {
        strings.remove(index)?.fade()
    }

    fun playString(index: Int, voice: GuitarVoice) = synchronized(lock) {
        if (index < 0) return@synchronized
        strings.put(index, voice)?.fade()
        play(voice)
    }

    fun play(voice: GuitarVoice) = synchronized(lock) {
        voices.remove(voice)
        // Released strings leave the map before their fades finish. A sparse
        // attack after a dense chord must not shrink the score pool mid-fade.
        val limit = if (anchored && session > canceledThrough) MAX_GUITAR_VOICES
                    else minOf(MAX_GUITAR_VOICES, maxOf(14, 2 * strings.size))
        while (voices.size >= limit) {
            // A sample can finish between events in the same render block.
            val tail = voices.firstOrNull { it.finished } ?: voices.firstOrNull { it.fading } ?: voices.first()
            voices.remove(tail)
            tail.finished = true
        }
        voice.position = 0.0
        voice.finished = false
        voice.fadeFrames = -1
        voices.add(voice)
        lock.notifyAll()
    }

    fun sounding() = synchronized(lock) {
        // A rest may span two score batches. Flushing here would add another
        // device startup delay to the next attack. The transport cancels at end.
        voices.isNotEmpty() || events.isNotEmpty() || click != null || (anchored && session > canceledThrough)
    }

    fun clear() = synchronized(lock) {
        voices.forEach { it.finished = true }
        voices.clear()
        strings.clear()
        click = null
        cancel(session)
        park()
    }

    fun render(output: ShortArray) = synchronized(lock) {
        val blockEnd = rendered + output.size / 2
        var offset = 0
        while (rendered < blockEnd) {
            val event = events.peek()
            val clock = click
            if (event != null && event.frame <= rendered) {
                events.remove()
                if (event.attack) playString(event.string, event.voice)
                else if (strings[event.string] === event.voice) stopString(event.string)
            } else if (clock != null && clock.nextFrame <= rendered) {
                emitClick(clock)
            } else {
                val next = minOf(event?.frame ?: blockEnd, clock?.nextFrame ?: blockEnd, blockEnd)
                val count = (next - rendered).toInt()
                renderFrames(output, offset, offset + count)
                rendered = next
                offset += count
            }
        }
        voices.removeAll { it.finished }
        strings.entries.removeAll { it.value.finished }
    }

    private fun renderFrames(output: ShortArray, start: Int, end: Int) {
        if (voices.isEmpty()) {
            output.fill(0, start * 2, end * 2)
            return
        }
        // Picked strings are already mono PCM at the output rate. Keep the
        // general mixer for fades, final partial blocks and overlapping notes.
        if (voices.size == 1) {
            val voice = voices[0]
            val count = end - start
            if (!voice.finished && !voice.fading && voice.channels == 1 &&
                voice.step == 1.0 && voice.position + count <= voice.frames) {
                val gain = voice.gain.toDouble()
                var source = 44 + voice.position.toInt() * 2
                var dest = start * 2
                repeat(count) {
                    val sample = (voice.pcm.getShort(source) * gain).toInt().coerceIn(-32768, 32767).toShort()
                    output[dest++] = sample
                    output[dest++] = sample
                    source += 2
                }
                voice.position += count
                return
            }
        }
        for (frame in start until end) {
            var left = 0.0
            var right = 0.0
            var activeVoices = 0
            for (voiceIndex in voices.indices) {
                val voice = voices[voiceIndex]
                if (voice.finished) continue
                val at = voice.position.toInt()
                if (at >= voice.frames || voice.fadeFrames == 0) {
                    voice.finished = true
                    continue
                }
                activeVoices++
                val fraction = voice.position - at
                val gain = voice.gain * if (voice.fading) voice.fadeFrames.toDouble() / voice.fadeLength else 1.0
                fun sample(channel: Int): Double {
                    val a = voice.pcm.getShort(44 + (at * voice.channels + channel) * 2).toDouble()
                    if (fraction == 0.0) return a * gain
                    val next = minOf(at + 1, voice.frames - 1)
                    val b = voice.pcm.getShort(44 + (next * voice.channels + channel) * 2).toDouble()
                    return (a + (b - a) * fraction) * gain
                }
                val first = sample(0)
                left += first
                right += if (voice.channels == 1) first else sample(1)
                voice.position += voice.step
                if (voice.fading) voice.fadeFrames--
            }
            // Roll off overlapping peaks before conversion, keeping stereo ratios intact.
            val peak = maxOf(abs(left), abs(right))
            if (activeVoices > 1 && peak > BRUSH_PEAK) {
                val gain = (BRUSH_PEAK + HEADROOM * tanh((peak - BRUSH_PEAK) / HEADROOM)) / peak
                left *= gain
                right *= gain
            }
            output[frame * 2] = left.toInt().coerceIn(-32768, 32767).toShort()
            output[frame * 2 + 1] = right.toInt().coerceIn(-32768, 32767).toShort()
        }
    }
}

internal class GuitarVoice(private val mix: GuitarMix, bytes: ByteArray, val scoreSession: Double = 0.0,
                          val scoreAtMs: Double = -1.0) {
    var nativeGate = scoreSession > 0
    val pcm: ByteBuffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    val step: Double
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
        val sourceRate = pcm.getInt(24)
        channels = pcm.getShort(22).toInt()
        require(sourceRate in 8000..192000 && channels in 1..2 && pcm.getShort(34).toInt() == 16)
        require((bytes.size - 44) % (channels * 2) == 0)
        frames = (bytes.size - 44) / (channels * 2)
        step = sourceRate.toDouble() / mix.rate
    }

    fun setVolume(volume: Float) = synchronized(mix.lock) { gain = volume.coerceIn(0f, 1f) }
    fun play() = mix.play(this)
    fun playOnString(index: Int) = mix.playString(index, this)
    fun release() = synchronized(mix.lock) { finished = true }
    fun fade() = synchronized(mix.lock) { if (!fading) fadeFrames = fadeLength }
}

internal class GuitarMixer(private val rate: Int, requestedBurst: Int,
                          private val onPresentation: ((Double, Double) -> Unit)? = null) {
    // A blocking write can leave the next attack behind a whole premixed
    // block. Subdivide long output periods, keeping device capacity for
    // adaptive recovery and letting AudioTrack enforce its own minimum.
    private val outputPeriod = requestedBurst.coerceIn(64, 4096)
    private val burst = outputPeriod / ((outputPeriod - 1) / maxOf(64, rate * 6 / 1000) + 1)
    // Keep one render block in reserve after the sink takes a full period.
    // With long periods, recover in smaller steps instead of doubling latency.
    private val initialFrames = outputPeriod + burst
    private val bufferStep = maxOf(burst, outputPeriod / 2)
    private var minimumFrames = initialFrames
    private var bufferFrames = minimumFrames
    private val mix = GuitarMix(rate)
    @Volatile private var discardOutput = false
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

    fun startClick(samples: Array<ByteArray>, gains: FloatArray, beatMs: Double, division: Int, beats: Int,
                   accent: Boolean, pulse: Double, delayMs: Double, impact: ((Float) -> Unit)?) =
        mix.startClick(samples, gains, beatMs, division, beats, accent, pulse, delayMs, impact)
    fun stopClick() = mix.stopClick()

    fun scheduleScoreNotes(id: Double, elapsed: Double, notes: List<GuitarScoreNote>) = mix.schedule(id, elapsed, notes)
    fun cancelScoreNotes(id: Double, keepAtMs: DoubleArray = doubleArrayOf()) = mix.cancel(id, keepAtMs)
    fun pauseScoreNotes(id: Double) = synchronized(mix.lock) {
        if (mix.pauseScore(id)) {
            // Interrupt WRITE_BLOCKING now. Only flush on the worker, after
            // any in-flight short write has returned and before the next play.
            discardOutput = true
            track?.pause()
            mix.lock.notifyAll()
        }
    }
    fun releaseScoreString(id: Double, index: Int, atMs: Double) = mix.releaseScoreString(id, index, atMs)
    fun stopScore() = mix.stopScore()
    fun stopString(index: Int) = mix.stopString(index)

    private fun createTrack(): AudioTrack {
        val minimum = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT)
        check(minimum > 0)
        val output = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_GAME).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build())
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(maxOf(minimum, outputPeriod * 8 * 4))
            .apply { if (android.os.Build.VERSION.SDK_INT >= 26) setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY) }
            .build()
        try {
            val target = bufferFrames
            resizeBuffer(output, initialFrames)
            minimumFrames = bufferFrames // The device may enforce a larger floor.
            if (target > minimumFrames) resizeBuffer(output, target)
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
        val timestamp = AudioTimestamp()
        val steadyWindow = rate * 3
        var steadyFrames = 0
        var recoveryWindow = steadyWindow
        var reduced = false
        try {
            while (!closed) {
                synchronized(mix.lock) {
                    while (!closed && !discardOutput && !mix.sounding()) mix.lock.wait()
                }
                if (closed) break
                try {
                    var output = synchronized(mix.lock) {
                        val current = track ?: createTrack().also { track = it }
                        if (discardOutput) {
                            current.flush()
                            discardOutput = false
                        }
                        if (!mix.sounding()) return@synchronized null
                        current.play()
                        current
                    } ?: continue
                    resizeBuffer(output)
                    var silentFrames = 0
                    var writtenFrames = 0L
                    var timestampAfter = 0L
                    var underruns = output.underrunCount
                    while (!closed) {
                        val discard = synchronized(mix.lock) {
                            if (!discardOutput) mix.render(buffer)
                            discardOutput
                        }
                        if (discard) break
                        var offset = 0
                        var recovered = false
                        while (offset < buffer.size && !closed && !discardOutput) {
                            val written = output.write(buffer, offset, buffer.size - offset, AudioTrack.WRITE_BLOCKING)
                            if (discardOutput) break
                            if (written == AudioTrack.ERROR_DEAD_OBJECT && !recovered && !closed) {
                                synchronized(mix.lock) {
                                    if (discardOutput || closed) return@synchronized
                                    output.release()
                                    track = null
                                    output = createTrack().also { track = it }
                                    output.play()
                                }
                                if (closed || discardOutput) break
                                resizeBuffer(output)
                                underruns = output.underrunCount
                                writtenFrames = 0L
                                timestampAfter = 0L
                                mix.refreshPresentation()
                                steadyFrames = 0
                                reduced = false
                                recovered = true
                            } else {
                                check(written > 0) { "Guitar output failed: $written" }
                                offset += written
                                writtenFrames += written / 2
                            }
                        }
                        if (closed || discardOutput) break
                        // AudioTrack may restore itself after a route change without
                        // returning ERROR_DEAD_OBJECT, resetting its effective size.
                        if (output.bufferSizeInFrames != bufferFrames) resizeBuffer(output)
                        val currentUnderruns = output.underrunCount
                        val sounding = mix.sounding()
                        if (currentUnderruns > underruns) {
                            // Playback stopped advancing while the score clock kept running.
                            // Wait for a frame from the refilled output, not a stale timestamp.
                            timestampAfter = writtenFrames
                            mix.refreshPresentation()
                            if (reduced && steadyFrames < steadyWindow)
                                recoveryWindow = minOf(rate * 60, recoveryWindow * 2)
                            reduced = false
                            steadyFrames = 0
                            resizeBuffer(output, minOf(output.bufferCapacityInFrames, bufferFrames + bufferStep))
                            underruns = currentUnderruns
                        } else if (sounding && steadyFrames < recoveryWindow) {
                            steadyFrames += burst
                        }
                        val session = mix.pendingPresentation
                        if (session > 0 && onPresentation != null && writtenFrames >= bufferFrames &&
                            output.getTimestamp(timestamp) && timestamp.framePosition > timestampAfter) {
                            mix.presentationDelay(session, writtenFrames, timestamp)?.let { onPresentation(session, it) }
                        }
                        silentFrames = if (sounding) 0 else silentFrames + burst
                        // Drain the last audible block before parking the worker.
                        if (silentFrames > output.bufferSizeInFrames + burst) {
                            val idle = synchronized(mix.lock) {
                                if (mix.sounding()) false else {
                                    output.pause()
                                    output.flush()
                                    mix.park()
                                    // Recover from a transient load spike one burst at a
                                    // time, only after sustained clean audio and a fully
                                    // drained output. Back off if that size underruns again.
                                    if (bufferFrames > minimumFrames && steadyFrames >= recoveryWindow) {
                                        val previous = bufferFrames
                                        resizeBuffer(output, maxOf(minimumFrames, bufferFrames - bufferStep))
                                        reduced = bufferFrames < previous
                                        if (!reduced) minimumFrames = bufferFrames
                                        steadyFrames = 0
                                    }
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
                        discardOutput = false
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
