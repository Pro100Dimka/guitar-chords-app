package com.freetune

import android.media.AudioManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.AudioRecord
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaExtractor
import android.content.ComponentCallbacks2
import android.content.Context
import android.os.Build
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.view.HapticFeedbackConstants
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.*
import com.facebook.react.common.LifecycleState
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ConcurrentHashMap
import java.nio.ByteBuffer
import java.nio.ByteOrder

// Keep the full twelve-key TabTransport lookahead ready before its first attack.
private const val PREPARED_GUITARS_LIMIT = 12

class PerformanceAudio(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context), LifecycleEventListener, MemoryPressureListener {
    private val memoryRouter = (context.applicationContext as? ReactApplication)?.reactHost?.memoryPressureRouter
    private var sampleGeneration = 0L
    private var recorder: PolishedRecorder? = null
    private var player: MediaPlayer? = null
    private var cue: MediaPlayer? = null
    private var guitar: GuitarVoice? = null
    private var metronome: AudioTrack? = null
    private var drumGroove: AudioTrack? = null
    private var drumOffsetFrames = 0
    private var drumGeneration = 0L
    private var drumGain = 0f
    private val drumWorker = ThreadPoolExecutor(1, 1, 15, TimeUnit.SECONDS, ArrayBlockingQueue(1))
        .apply { allowCoreThreadTimeOut(true) }
    private val metronomeBeats = mutableMapOf<Int, AudioTrack>()
    private val recordedMetronomeBeats = mutableMapOf<String, AudioTrack>()
    private var recordedMetronomeBeat: AudioTrack? = null
    private val guitarStrings = mutableMapOf<Int, GuitarVoice>()
    private val hapticHandler = android.os.Handler(android.os.Looper.getMainLooper())
    @Volatile private var guitarClickGeneration = 0L
    @Volatile private var directClickGeneration = 0L
    private var lastGuitarAttack = -100L
    private var lastGuitarImpact = -100L
    private val guitarVibrator: Vibrator? by lazy {
        if (Build.VERSION.SDK_INT >= 31) {
            context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            context.getSystemService(Vibrator::class.java)
        }
    }
    private val guitarTouchAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
        .build()
    private val instrumentSampleRate = AudioTrack.getNativeOutputSampleRate(AudioManager.STREAM_MUSIC)
        .takeIf { it in 8000..192000 } ?: 22050
    private val guitarMixer = GuitarMixer(instrumentSampleRate,
        (context.getSystemService(Context.AUDIO_SERVICE) as AudioManager)
            .getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull() ?: 256) { session, delayMs ->
        context.runOnNativeModulesQueueThread {
            if (!invalidated && context.hasActiveReactInstance()) {
                val body = Arguments.createMap().apply {
                    putDouble("session", session)
                    putDouble("delayMs", delayMs)
                }
                context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("onScorePresentation", body)
            }
        }
    }
    private val guitarPcm = linkedMapOf<String, ByteArray>()
    private var guitarKeyLimit = 32
    private val preparedGuitars = linkedMapOf<String, GuitarVoice>()
    private val preparingGuitars = mutableSetOf<String>()
    private var take: File? = null
    private var lastTake: String? = null
    private val processing = ConcurrentHashMap.newKeySet<String>()
    private val worker = Executors.newSingleThreadExecutor()
    private val filesWorker = Executors.newSingleThreadExecutor()
    private val recordingFilesLock = Any()
    private val activeRecordingFiles = mutableSetOf<String>()
    private val samplerWorker = ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS, ArrayBlockingQueue(32))
    private var instrumentPlaybackActive = context.lifecycleState == LifecycleState.RESUMED
    private var invalidated = false
    private val directory get() = File(context.filesDir, "performances").apply { mkdirs() }
    private val audioManager get() = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        if (change < 0) {
            synchronized(this) {
                finishTake(); stopPlayback()
                if (!invalidated && context.hasActiveReactInstance()) emit("playbackInterrupted")
            }
        }
    }
    init {
        context.addLifecycleEventListener(this)
        memoryRouter?.addMemoryPressureListener(this)
        filesWorker.execute { try { reconcileRecordings() } catch (_: Exception) { emit("error") } }
    }
    override fun getName() = "PerformanceAudio"
    override fun getConstants(): Map<String, Any> = mapOf(
        "sampleRate" to instrumentSampleRate,
        "hasMetronomeVoice" to true,
        "hasInstrumentFLAC" to true,
        "hasExtendedScoreQueue" to true,
        "hasScorePresentationTime" to true,
        "hasMultiTrackScore" to true
    )
    private fun emit(state: String, uri: String? = null) {
        val body = Arguments.createMap().apply { putString("state", state); putString("uri", uri) }
        context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("onPerformanceAudio", body)
    }
    private fun focus() {
        if (audioManager.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
            throw IllegalStateException("Audio is in use")
    }
    @ReactMethod @Synchronized
    fun startTake(songId: String, promise: Promise) {
        if (invalidated || !songId.matches(Regex("[1-9][0-9]*")) || recorder != null || processing.isNotEmpty()) { promise.reject("RECORDING_BUSY", "Recording unavailable"); return }
        stopPlayback()
        var ownedFile: File? = null
        var capture: PolishedRecorder? = null
        try {
            focus()
            val recording = PolishedRecorder()
            capture = recording
            val file = reserveActiveRecordingFile(songId)
            ownedFile = file
            take = file
            recorder = recording
            lastTake = null
            worker.execute {
                val output = File(directory, file.nameWithoutExtension + ".processing.m4a")
                var state = "saved"
                var began = false
                try {
                    android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_AUDIO)
                    val interrupted = recording.write(output, {
                        began = true
                        promise.resolve(file.absolutePath)
                    }) {
                        synchronized(this) { if (recorder === recording) finishTake() }
                    }
                    check(output.length() > 0 && output.renameTo(file))
                    if (interrupted) {
                        state = "interrupted"
                        runCatching { File(directory, file.nameWithoutExtension + ".interrupted").createNewFile() }
                    }
                } catch (error: Exception) {
                    file.delete()
                    state = "error"
                    if (!began) promise.reject("RECORDING_FAILED", error)
                } finally {
                    recording.release()
                    output.delete()
                    synchronized(recordingFilesLock) { activeRecordingFiles.remove(file.absolutePath) }
                    synchronized(this) {
                        if (recorder === recording) {
                            recorder = null
                            take = null
                            audioManager.abandonAudioFocus(focusListener)
                        }
                        if (state == "error" && lastTake == file.absolutePath) lastTake = null
                    }
                    // A pause can publish "processing" before the microphone starts.
                    // Close that event even if start failed and the file was removed.
                    val wasProcessing = processing.remove(file.absolutePath)
                    if (began || wasProcessing) emit(state, file.absolutePath)
                }
            }
        } catch (error: Exception) {
            capture?.release()
            recorder = null
            take = null
            synchronized(recordingFilesLock) {
                ownedFile?.let { it.delete(); activeRecordingFiles.remove(it.absolutePath) }
            }
            audioManager.abandonAudioFocus(focusListener)
            promise.reject("RECORDING_FAILED", error)
        }
    }
    @Synchronized private fun finishTake(): String? {
        val capture = recorder ?: return lastTake
        val file = take
        recorder = null
        take = null
        lastTake = file?.absolutePath
        if (file != null) {
            processing.add(file.absolutePath)
            emit("processing", file.absolutePath)
        }
        capture.stop()
        audioManager.abandonAudioFocus(focusListener)
        return lastTake
    }
    @ReactMethod fun stopTake(promise: Promise) { promise.resolve(finishTake()) }
    private fun localFile(path: String): File {
        val file = File(path).canonicalFile
        require(file.parentFile == directory.canonicalFile && file.name.matches(Regex("song-[0-9]+-[0-9]+\\.(m4a|wav)")))
        return file
    }
    private fun reserveActiveRecordingFile(songId: String): File = synchronized(recordingFilesLock) {
        reserveRecordingFile(directory, songId).also { activeRecordingFiles.add(it.absolutePath) }
    }
    private fun File.recordingEntries(): Array<File> =
        listFiles() ?: throw java.io.IOException("Cannot read recordings directory")

    private fun reconcileRecordings() {
        val folder = directory
        val entries = folder.recordingEntries()
        entries.filter { it.name.matches(Regex("song-[0-9]+-[0-9]+\\.processing\\.m4a")) }.forEach { partial ->
            val target = File(folder, partial.name.removeSuffix(".processing.m4a") + ".m4a")
            val recover = synchronized(recordingFilesLock) {
                if (target.absolutePath in activeRecordingFiles) false
                else if (target.length() > 0) { check(partial.delete()); false }
                else true
            }
            if (!recover) return@forEach
            // Decoder/file scans never hold the playback/lifecycle monitor or
            // the short reservation lock needed to start a new recording.
            val extractor = MediaExtractor()
            val valid = try {
                extractor.setDataSource(partial.absolutePath)
                val track = (0 until extractor.trackCount).firstOrNull {
                    extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
                }
                if (track == null) false else {
                    extractor.selectTrack(track)
                    extractor.sampleTime >= 0 && extractor.readSampleData(ByteBuffer.allocate(16384), 0) > 0
                }
            } catch (_: Exception) { false } finally { extractor.release() }
            synchronized(recordingFilesLock) {
                if (target.absolutePath in activeRecordingFiles || !partial.exists()) return@synchronized
                if (target.length() > 0) check(partial.delete())
                else if (valid) {
                    check(!target.exists() || target.delete())
                    check(partial.renameTo(target))
                    runCatching { File(folder, target.nameWithoutExtension + ".interrupted").createNewFile() }
                } else check(partial.delete())
            }
        }
        entries.filter { it.name.matches(Regex("song-[0-9]+-[0-9]+\\.(m4a|wav)")) }.forEach { file ->
            synchronized(recordingFilesLock) {
                if (file.absolutePath !in activeRecordingFiles && file.exists() && file.length() == 0L) check(file.delete())
            }
        }
        entries.filter { it.name.matches(Regex("song-[0-9]+-[0-9]+\\.interrupted")) }.forEach { marker ->
            synchronized(recordingFilesLock) {
                if (!File(folder, marker.nameWithoutExtension + ".m4a").exists() &&
                    !File(folder, marker.nameWithoutExtension + ".processing.m4a").exists() && marker.exists()) check(marker.delete())
            }
        }
    }
    @ReactMethod fun readChordRecording(chord: String, promise: Promise) {
        try {
            require(chord.matches(Regex("[A-G]#?m?")))
            filesWorker.execute {
                try {
                    val name = chord.replace("#", "sharp") + ".json"
                    promise.resolve(context.assets.open(name).bufferedReader().use { it.readText() })
                } catch (error: Exception) { promise.reject("CHORD_READ_FAILED", error) }
            }
        } catch (error: Exception) { promise.reject("CHORD_READ_FAILED", error) }
    }
    @ReactMethod fun listTakes(songId: String, promise: Promise) {
        try {
            filesWorker.execute {
                try {
                    reconcileRecordings()
                    val folder = directory
                    val files = folder.recordingEntries().filter { it.name.startsWith("song-${songId}-") && it.name.matches(Regex("song-[0-9]+-[0-9]+\\.(m4a|wav)")) }
                        .map { file -> Triple(file, file.lastModified(), file.length()) }
                        .sortedByDescending { it.second }
                    val currentTake = synchronized(this) { take }
                    val rows = Arguments.createArray()
                    files.filter { it.first != currentTake }.forEach { (file, date, bytes) ->
                        rows.pushMap(Arguments.createMap().apply {
                            putString("path", file.absolutePath); putDouble("date", date.toDouble()); putDouble("bytes", bytes.toDouble())
                            putBoolean("processing", processing.contains(file.absolutePath))
                            putBoolean("interrupted", File(folder, file.nameWithoutExtension + ".interrupted").exists())
                        })
                    }
                    promise.resolve(rows)
                } catch (error: Exception) { promise.reject("RECORDING_READ_FAILED", error) }
            }
        } catch (error: Exception) { promise.reject("RECORDING_READ_FAILED", error) }
    }
    @ReactMethod @Synchronized fun playTake(path: String, promise: Promise) {
        if (recorder != null) { promise.reject("RECORDING_BUSY", "Recording in progress"); return }
        stopPlayback()
        try {
            val file = localFile(path)
            require(!processing.contains(file.absolutePath))
            require(file.isFile)
            focus()
            val playback = MediaPlayer()
            player = playback
            playback.setDataSource(file.absolutePath)
            playback.setOnCompletionListener { finishTakePlayback(it, false) }
            playback.setOnErrorListener { completed, _, _ -> finishTakePlayback(completed, true); true }
            playback.prepare()
            playback.start()
            promise.resolve(playback.duration.toDouble())
        } catch (error: Exception) { stopPlayback(); promise.reject("PLAYBACK_FAILED", error) }
    }
    @Synchronized private fun finishTakePlayback(completed: MediaPlayer, failed: Boolean) {
        if (player !== completed) return
        stopPlayback()
        if (failed) emit("error")
    }
    @ReactMethod @Synchronized fun stopPlayback() {
        stopGuitarClick()
        guitarMixer.stopScore()
        stopDrumGroove()
        val wasPlaying = player != null
        player?.release(); player = null
        cue?.release(); cue = null
        guitar?.release(); guitar = null
        metronome?.release(); metronome = null
        metronomeBeats.values.forEach { it.release() }; metronomeBeats.clear()
        recordedMetronomeBeat = null
        recordedMetronomeBeats.values.forEach { it.release() }; recordedMetronomeBeats.clear()
        guitarStrings.values.forEach { it.release() }; guitarStrings.clear()
        if (recorder == null) audioManager.abandonAudioFocus(focusListener)
        if (wasPlaying) emit("stopped")
    }
    @ReactMethod @Synchronized fun deleteTake(path: String, promise: Promise) {
        try {
            val file = localFile(path)
            require(recorder == null && processing.none { File(it).canonicalFile == file })
            stopPlayback()
            synchronized(recordingFilesLock) {
                require(file.absolutePath !in activeRecordingFiles)
                val partial = File(file.parentFile, file.nameWithoutExtension + ".processing.m4a")
                require(!partial.exists() || partial.delete())
                require(file.delete())
                File(file.parentFile, file.nameWithoutExtension + ".interrupted").delete()
            }
            promise.resolve(true)
        }
        catch (error: Exception) { promise.reject("DELETE_FAILED", error) }
    }
    @ReactMethod @Synchronized fun playSuccess() {
        if (!instrumentPlaybackActive || recorder != null || player != null) return
        cue?.release()
        cue = MediaPlayer.create(context, R.raw.tuner_success)?.apply {
            setVolume(0.3f, 0.3f)
            setOnCompletionListener { synchronized(this@PerformanceAudio) { if (cue === it) cue = null; it.release() } }
            start()
        }
    }
    private fun guitarTrack(bytes: ByteArray): GuitarVoice = guitarMixer.prepare(bytes)
    private fun pcmTrack(
        bytes: ByteArray, rate: Int, channels: Int, offset: Int = 0,
        usage: Int = AudioAttributes.USAGE_GAME
    ): AudioTrack {
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(usage).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(if (channels == 2) AudioFormat.CHANNEL_OUT_STEREO else AudioFormat.CHANNEL_OUT_MONO).build())
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(bytes.size - offset)
            .apply {
                // Drum loops and recorded beats can use the fast path at the output rate too.
                if (Build.VERSION.SDK_INT >= 26 && rate == instrumentSampleRate)
                    setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
            }
            .build()
        try {
            check(track.write(bytes, offset, bytes.size - offset) == bytes.size - offset)
            return track
        } catch (error: Exception) { track.release(); throw error }
    }
    @ReactMethod fun startDrumGroove(wave: String, volume: Double) {
        startDrumGrooveAt(wave, volume, 0.0)
    }
    @ReactMethod @Synchronized fun startDrumGrooveAt(wave: String, volume: Double, offset: Double) {
        if (!instrumentPlaybackActive || recorder != null ||
            !volume.isFinite() || !offset.isFinite() || offset < 0 || wave.length > 8_000_000) {
            stopDrumGroove()
            return
        }
        val generation = ++drumGeneration
        val started = SystemClock.elapsedRealtimeNanos()
        drumGain = volume.coerceIn(0.0, 1.0).toFloat()
        // Only the newest pending change matters. Keep the audible track until
        // its replacement has decoded, accepted the PCM and started playing.
        drumWorker.queue.clear()
        drumWorker.execute { prepareDrumGroove(wave, offset, generation, started) }
    }
    private fun prepareDrumGroove(wave: String, offset: Double, generation: Long, started: Long) {
        var pending: AudioTrack? = null
        try {
            val bytes = android.util.Base64.decode(wave, android.util.Base64.DEFAULT)
            require(bytes.size > 44)
            val wav = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
            val rate = wav.getInt(24)
            val channels = wav.getShort(22).toInt()
            require(rate in 8000..192000 && channels in 1..2 && wav.getShort(34).toInt() == 16)
            val frames = (bytes.size - 44) / (channels * 2)
            val track = pcmTrack(bytes, rate, channels, offset = 44, usage = AudioAttributes.USAGE_MEDIA)
            pending = track
            check(track.setLoopPoints(0, frames, -1) == AudioTrack.SUCCESS)
            synchronized(this) {
                if (generation != drumGeneration || !instrumentPlaybackActive || recorder != null) return
                val elapsed = (SystemClock.elapsedRealtimeNanos() - started) / 1e9
                val phase = offset + if (elapsed > 0.025) elapsed else 0.0
                val position = Math.round(phase * rate).rem(frames.toLong()).toInt()
                if (position > 0) check(track.setPlaybackHeadPosition(position) == AudioTrack.SUCCESS)
                track.setVolume(drumGain)
                track.play()
                val previous = drumGroove
                drumGroove = track
                drumOffsetFrames = position
                pending = null
                previous?.release()
            }
        } catch (_: Exception) {
            // Retain the last usable loop if the output route rejected this one.
        } finally { pending?.release() }
    }
    @ReactMethod @Synchronized fun drumPositionMs(promise: Promise) {
        val track = drumGroove
        val stamp = android.media.AudioTimestamp()
        // AudioTrack timestamps count frames presented since play, including
        // loop iterations. A static track may have started partway into a bar.
        val position = try {
            if (track != null && track.getTimestamp(stamp) && stamp.framePosition > 0L)
                (stamp.framePosition + drumOffsetFrames) * 1000.0 / track.sampleRate +
                    (System.nanoTime() - stamp.nanoTime) / 1e6
            else -1.0
        } catch (_: IllegalStateException) { -1.0 }
        promise.resolve(position)
    }
    @ReactMethod @Synchronized fun updateDrumGroove(volume: Double, haptics: Double) {
        if (!volume.isFinite() || !haptics.isFinite()) return
        drumGain = volume.coerceIn(0.0, 1.0).toFloat()
        drumGroove?.setVolume(drumGain)
        if (drumGroove != null && haptics > 0) guitarImpact(0, haptics.coerceIn(0.0, 1.0).toFloat())
    }
    @ReactMethod @Synchronized fun stopDrumGroove() {
        drumGeneration++
        drumWorker.queue.clear()
        drumGroove?.release()
        drumGroove = null
    }
    @ReactMethod @Synchronized fun setMetronome(tempo: Double, enabled: Boolean, phase: Double) {
        setMetronomePattern(tempo, enabled, phase, 4.0)
    }
    @ReactMethod @Synchronized fun setMetronomePattern(tempo: Double, enabled: Boolean, phase: Double, beats: Double) {
        fadeGuitar(metronome); metronome = null
        if (!enabled || !instrumentPlaybackActive || recorder != null || !tempo.isFinite() || tempo !in 40.0..200.0 || !beats.isFinite()) return
        val count = beats.toInt().coerceIn(1, 32)
        val rate = instrumentSampleRate
        val beatFrames = Math.round(rate * 60.0 / tempo).toInt()
        val frames = beatFrames * count
        val shift = if (phase.isFinite()) Math.round(beatFrames * ((phase % count + count) % count)).toInt() % frames else 0
        val pcm = ByteBuffer.allocate(frames * 2).order(ByteOrder.LITTLE_ENDIAN)
        for (beat in 0 until count) {
            val frequency = if (beat == 0) 1800.0 else 900.0
            val level = if (beat == 0) 0.24 else 0.12
            for (index in 0 until (rate * 0.03).toInt()) {
                val time = index.toDouble() / rate
                val value = level * kotlin.math.sin(2 * Math.PI * frequency * time) *
                    (1 - kotlin.math.exp(-3000 * time)) * kotlin.math.exp(-180 * time) *
                    (1 - index.toDouble() / (rate * 0.03 - 1))
                val at = (beat * beatFrames + index - shift + frames) % frames
                pcm.putShort(at * 2, (value * 32767).toInt().toShort())
            }
        }
        try {
            val track = pcmTrack(pcm.array(), rate, 1)
            metronome = track
            check(track.setLoopPoints(0, frames, -1) == AudioTrack.SUCCESS)
            track.play()
        } catch (_: Exception) { metronome?.release(); metronome = null }
    }
    // The tab transport owns timing. These cached static voices play one click only.
    @ReactMethod @Synchronized fun playMetronomeBeat(accent: Double, volume: Double) {
        if (!instrumentPlaybackActive || recorder != null || !accent.isFinite() || !volume.isFinite() || volume <= 0) return
        val kind = Math.round(accent.coerceIn(0.0, 2.0)).toInt()
        try {
            val voice = metronomeBeats.getOrPut(kind) {
                val rate = instrumentSampleRate
                val frames = (rate * 0.03).toInt()
                val frequency = when (kind) { 2 -> 1800.0; 1 -> 1350.0; else -> 900.0 }
                val level = when (kind) { 2 -> 0.24; 1 -> 0.18; else -> 0.12 }
                val pcm = ByteBuffer.allocate(frames * 2).order(ByteOrder.LITTLE_ENDIAN)
                for (index in 0 until frames) {
                    val time = index.toDouble() / rate
                    val value = level * kotlin.math.sin(2 * Math.PI * frequency * time) *
                        (1 - kotlin.math.exp(-3000 * time)) * kotlin.math.exp(-180 * time) *
                        (1 - index.toDouble() / (frames - 1))
                    pcm.putShort((value * 32767).toInt().toShort())
                }
                pcmTrack(pcm.array(), rate, 1)
            }
            voice.pause()
            check(voice.setPlaybackHeadPosition(0) == AudioTrack.SUCCESS)
            voice.setVolume(volume.coerceIn(0.0, 1.0).toFloat())
            voice.play()
        } catch (_: Exception) { metronomeBeats.remove(kind)?.release() }
    }
    @ReactMethod @Synchronized fun stopMetronomeBeats() {
        metronomeBeats.values.forEach { runCatching { it.pause(); it.setPlaybackHeadPosition(0) } }
    }
    @ReactMethod @Synchronized fun prepareGuitar(key: String, wave: String) {
        if (invalidated || key.length > 256 || wave.length > 8_000_000) return
        if (isRecordedMetronome(key)) {
            if (recordedMetronomeBeats.containsKey(key)) return
            runCatching {
                val bytes = android.util.Base64.decode(wave, android.util.Base64.DEFAULT)
                require(bytes.size > 44)
                val wav = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
                val rate = wav.getInt(24)
                val channels = wav.getShort(22).toInt()
                require(rate in 8000..192000 && channels in 1..2 && wav.getShort(34).toInt() == 16)
                // Let Android settle its start ramp before the recorded transient.
                val leadInBytes = (rate * 24 / 1000) * channels * 2
                val pcm = ByteArray(leadInBytes + bytes.size - 44)
                bytes.copyInto(pcm, destinationOffset = leadInBytes, startIndex = 44)
                recordedMetronomeBeats[key] = pcmTrack(pcm, rate, channels, usage = AudioAttributes.USAGE_MEDIA)
            }
            return
        }
        try {
            val bytes = guitarPcm[key] ?: android.util.Base64.decode(wave, android.util.Base64.DEFAULT).also {
                require(it.size > 44)
                guitarPcm[key] = it
            }
            guitarPcm.remove(key); guitarPcm[key] = bytes
            if (!preparedGuitars.containsKey(key)) preparedGuitars[key] = guitarTrack(bytes)
            while (preparedGuitars.size > PREPARED_GUITARS_LIMIT) preparedGuitars.remove(preparedGuitars.keys.first())?.release()
            trimGuitarCache()
        } catch (_: Exception) { preparedGuitars.remove(key)?.release(); guitarPcm.remove(key) }
    }
    @ReactMethod @Synchronized fun playGuitar(wave: String) {
        val key = wave.hashCode().toString()
        prepareGuitar(key, wave)
        playPreparedGuitar(key)
    }
    @ReactMethod @Synchronized fun prepareFingering(key: String, wave: String, promise: Promise) {
        if (invalidated || key.length > 256 || wave.length > 8_000_000) { promise.resolve(false); return }
        // A resident sample already has validated PCM. After a retrigger the
        // spare cursor may still be queued; creating a cursor at attack time
        // shares this PCM and the same hardware mixer.
        if (preparedGuitars.containsKey(key) || wave.isEmpty()) {
            val bytes = guitarPcm.remove(key)
            if (bytes != null) guitarPcm[key] = bytes
            promise.resolve(bytes != null); return
        }
        val generation = sampleGeneration
        try { samplerWorker.execute {
            var prepared: GuitarVoice? = null
            var ready = false
            try {
                val bytes = synchronized(this) {
                    if (invalidated || generation != sampleGeneration) { promise.resolve(false); return@execute }
                    if (preparedGuitars.containsKey(key)) { promise.resolve(true); return@execute }
                    guitarPcm[key]
                } ?: instrumentSample(wave)
                require(bytes.size > 44)
                prepared = guitarTrack(bytes)
                synchronized(this) {
                    if (!invalidated && generation == sampleGeneration) {
                        guitarPcm.remove(key); guitarPcm[key] = bytes
                        if (!preparedGuitars.containsKey(key)) {
                            preparedGuitars[key] = prepared!!
                            prepared = null
                        }
                        while (preparedGuitars.size > PREPARED_GUITARS_LIMIT) preparedGuitars.remove(preparedGuitars.keys.first())?.release()
                        trimGuitarCache()
                        ready = preparedGuitars.containsKey(key)
                    }
                }
            } catch (_: Exception) {
                // Failed/invalidated preparation never publishes a partial voice.
            } finally { prepared?.release() }
            promise.resolve(ready)
        } } catch (_: RejectedExecutionException) { promise.resolve(false) }
    }
    @ReactMethod @Synchronized fun startGuitarClick(keys: ReadableArray, gains: ReadableArray, beatMs: Double,
        division: Double, beats: Double, accent: Boolean, pulse: Double, delayMs: Double, vibration: Boolean, promise: Promise) {
        // Replacing the clock cancels its queued taps while preserving the
        // downbeat just posted by the bridge. An explicit stop cancels both.
        val generation = ++guitarClickGeneration
        guitarMixer.stopClick()
        val valid = instrumentPlaybackActive && recorder == null && player == null &&
            keys.size() == 3 && gains.size() == 3 && division % 1.0 == 0.0 && beats % 1.0 == 0.0
        val started = valid && try {
            val samples = Array(3) { guitarPcm[keys.getString(it)] ?: throw IllegalArgumentException("Missing click") }
            val volumes = FloatArray(3) { gains.getDouble(it).toFloat() }
            guitarMixer.startClick(samples, volumes, beatMs, division.toInt(), beats.toInt(), accent, pulse, delayMs,
                if (vibration) { intensity -> guitarImpact(6, intensity, generation) } else null)
        } catch (_: RuntimeException) { false }
        promise.resolve(started)
    }

    @ReactMethod @Synchronized fun stopGuitarClick() {
        directClickGeneration++
        guitarClickGeneration++
        guitarMixer.stopClick()
    }

    @ReactMethod @Synchronized fun setScoreSampleCount(count: Int) {
        guitarKeyLimit = count.coerceIn(28, 128) + 4
        trimGuitarCache()
    }
    private fun trimGuitarCache() {
        while (guitarPcm.size > guitarKeyLimit || guitarPcm.values.sumOf { it.size.toLong() } > 32L * 1024 * 1024) {
            val oldest = guitarPcm.keys.first()
            guitarPcm.remove(oldest)
            preparedGuitars.remove(oldest)?.release()
        }
    }
    @ReactMethod @Synchronized fun scheduleScoreNotes(session: Double, elapsedMs: Double, notes: ReadableArray) {
        if (notes.size() > 256) return
        if (!instrumentPlaybackActive || recorder != null || player != null) {
            guitarMixer.cancelScoreNotes(session)
            return
        }
        val batch = ArrayList<GuitarScoreNote>(notes.size())
        for (index in 0 until notes.size()) {
            try {
                val item = notes.getMap(index) ?: continue
                val bytes = guitarPcm[item.getString("key")] ?: continue
                val string = item.getDouble("string")
                if (string < 0 || string >= Int.MAX_VALUE.toDouble() || string == 6.0 || string % 1 != 0.0) continue
                batch.add(GuitarScoreNote(string.toInt(), item.getDouble("atMs"), item.getDouble("endMs"), bytes))
            } catch (_: RuntimeException) {
                // An entry with a missing key or the wrong bridge type cannot sound.
            }
        }
        guitarMixer.scheduleScoreNotes(session, elapsedMs, batch)
    }

    @ReactMethod @Synchronized fun pauseScoreNotes(session: Double) {
        guitarMixer.pauseScoreNotes(session)
    }

    @ReactMethod @Synchronized fun cancelScoreNotes(session: Double, keepAtMs: ReadableArray?) {
        val keep = if (keepAtMs == null) doubleArrayOf() else DoubleArray(keepAtMs.size()) { index ->
            try { keepAtMs.getDouble(index) } catch (_: RuntimeException) { -1.0 }
        }
        guitarMixer.cancelScoreNotes(session, keep)
    }

    @ReactMethod @Synchronized fun releaseScoreString(session: Double, index: Int, atMs: Double) {
        guitarMixer.releaseScoreString(session, index, atMs)
    }

    @ReactMethod @Synchronized fun playGuitarString(key: String, index: Int) {
        attackGuitarString(key, index, GUITAR_STRING_VOLUME, 0f)
    }
    @ReactMethod @Synchronized fun pluckGuitarString(key: String, index: Int) {
        attackGuitarString(key, index, GUITAR_STRING_VOLUME, 1f)
    }
    @ReactMethod @Synchronized fun playDynamicGuitarString(key: String, index: Int, volume: Double, haptics: Double) {
        if (!volume.isFinite() || !haptics.isFinite()) return
        attackGuitarString(key, index, volume.coerceIn(0.0, 1.0).toFloat(), haptics.coerceIn(0.0, 1.0).toFloat())
    }
    private fun attackGuitarString(key: String, index: Int, volume: Float, intensity: Float) {
        val metronomeVoice = index == 6 && key.startsWith("metronome:wood:")
        if (!instrumentPlaybackActive || recorder != null || (index < 0 || (index == 6 && !metronomeVoice))) return
        if (metronomeVoice && isRecordedMetronome(key)) {
            fadeGuitar(guitarStrings.remove(index))
            playRecordedMetronome(key, volume, intensity)
            return
        }
        if (metronomeVoice) stopRecordedMetronome()
        val bytes = guitarPcm[key] ?: return
        val voice = try { preparedGuitars.remove(key) ?: guitarTrack(bytes) } catch (_: Exception) { return }
        fadeGuitar(guitarStrings.remove(index))
        try {
            voice.setVolume(volume)
            guitarStrings[index] = voice
            voice.playOnString(index)
        } catch (_: Exception) { guitarStrings.remove(index); voice.release(); return }
        if (intensity > 0f) guitarImpact(index, intensity)
        replenishGuitar(key, bytes)
    }
    private fun isRecordedMetronome(key: String) =
        key == "metronome:wood:recorded-accent" || key == "metronome:wood:recorded-beat"

    private fun playRecordedMetronome(key: String, volume: Float, intensity: Float) {
        val track = recordedMetronomeBeats[key] ?: return
        stopRecordedMetronome()
        try {
            check(track.setPlaybackHeadPosition(0) == AudioTrack.SUCCESS)
            track.setVolume(volume)
            track.play()
            recordedMetronomeBeat = track
            if (intensity > 0f) guitarImpact(6, intensity)
        } catch (_: Exception) {
            recordedMetronomeBeats.remove(key)?.release()
        }
    }

    private fun stopRecordedMetronome() {
        recordedMetronomeBeat?.let { runCatching { it.pause() } }
        recordedMetronomeBeat = null
    }
    private fun guitarImpact(string: Int, intensity: Float, clickGeneration: Long? = null) {
        val metronome = string == 6
        val index = if (metronome) 0 else string
        val directGeneration = directClickGeneration
        val attack = SystemClock.uptimeMillis()
        // Manual attacks arrive on the module queue. The mixer posts only the
        // main beat and never accesses an Activity or takes the module lock.
        if (!metronome) {
            if (attack - lastGuitarAttack < 50L) return
            lastGuitarAttack = attack
        }
        hapticHandler.post {
            if (metronome && directGeneration != directClickGeneration) return@post
            if (clickGeneration != null && clickGeneration != guitarClickGeneration) return@post
            val view = context.currentActivity?.window?.decorView ?: return@post
            if (!view.hasWindowFocus() || SystemClock.uptimeMillis() - attack >= 40L) return@post
            if (Settings.System.getInt(context.contentResolver, Settings.System.HAPTIC_FEEDBACK_ENABLED, 1) == 0) return@post
            val vibrator = guitarVibrator ?: return@post
            if (!vibrator.hasVibrator()) return@post
            val amplitudeControl = Build.VERSION.SDK_INT >= 26 && vibrator.hasAmplitudeControl()
            val needsPulse = Build.VERSION.SDK_INT >= 30 && !amplitudeControl &&
                vibrator.areAllEffectsSupported(VibrationEffect.EFFECT_TICK) != Vibrator.VIBRATION_EFFECT_SUPPORT_YES
            val effect = if (Build.VERSION.SDK_INT >= 34) {
                if (index < 3) HapticFeedbackConstants.SEGMENT_TICK
                else HapticFeedbackConstants.SEGMENT_FREQUENT_TICK
            } else {
                if (index < 3) HapticFeedbackConstants.KEYBOARD_TAP
                else HapticFeedbackConstants.CLOCK_TICK
            }
            val now = SystemClock.uptimeMillis()
            // The meter takes priority over a nearby pluck. A following manual
            // impact still observes the motor recovery interval.
            val minimumSpacing = if (amplitudeControl) 50L else 88L
            if (now - attack >= 40L || (!metronome && now - lastGuitarImpact < minimumSpacing)) return@post
            lastGuitarImpact = now
            if (!needsPulse && !amplitudeControl && intensity >= 0.95f && view.performHapticFeedback(effect)) return@post
            val duration = if (amplitudeControl) {
                if (index < 3) 18L else 12L
            } else {
                // Coin motors need time to spin up before a pulse can be felt.
                val minimum = if (index < 3) 22L else 18L
                val range = if (index < 3) 40L else 29L
                minimum + (range * intensity).toLong()
            }
            val amplitude = if (amplitudeControl) {
                ((240 - index * 11) * intensity).toInt().coerceIn(1, 255)
            } else VibrationEffect.DEFAULT_AMPLITUDE
            runCatching {
                if (Build.VERSION.SDK_INT >= 26) {
                    vibrator.vibrate(
                        VibrationEffect.createOneShot(duration, amplitude),
                        guitarTouchAttributes
                    )
                } else {
                    vibrator.vibrate(duration, guitarTouchAttributes)
                }
            }
        }
    }
    @Synchronized private fun replenishGuitar(key: String, bytes: ByteArray) {
        if (invalidated || !preparingGuitars.add(key)) return
        try { samplerWorker.execute {
            val needed = synchronized(this) {
                !invalidated && guitarPcm[key] === bytes && !preparedGuitars.containsKey(key)
            }
            // Output initialization can block. Keep it outside the module lock.
            val prepared = if (needed) runCatching { guitarTrack(bytes) }.getOrNull() else null
            synchronized(this) {
                preparingGuitars.remove(key)
                if (prepared != null) {
                    if (invalidated || guitarPcm[key] !== bytes || preparedGuitars.containsKey(key)) prepared.release()
                    else {
                        preparedGuitars[key] = prepared
                        while (preparedGuitars.size > PREPARED_GUITARS_LIMIT) preparedGuitars.remove(preparedGuitars.keys.first())?.release()
                    }
                }
            }
        } } catch (_: RejectedExecutionException) { preparingGuitars.remove(key) }
    }
    @ReactMethod @Synchronized fun stopGuitarString(index: Int) {
        guitarMixer.stopString(index)
        if (index == 6) { directClickGeneration++; stopRecordedMetronome() }
        fadeGuitar(guitarStrings.remove(index))
    }
    private fun fadeGuitar(previous: GuitarVoice?) { previous?.fade() }
    private fun fadeGuitar(previous: AudioTrack?, volume: Float = 1f) {
        if (previous == null) return
        val handler = android.os.Handler(android.os.Looper.getMainLooper())
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            try {
                val fade = previous.createVolumeShaper(android.media.VolumeShaper.Configuration.Builder()
                    .setDuration(16)
                    .setCurve(floatArrayOf(0f, 1f), floatArrayOf(1f, 0f))
                    .build())
                fade.apply(android.media.VolumeShaper.Operation.PLAY)
                handler.postDelayed({ previous.release(); runCatching { fade.close() } }, 24)
            } catch (_: Exception) { previous.release() }
        } else {
            for (step in 1..8) handler.postDelayed({
                runCatching { previous.setVolume(volume * (8 - step) / 8f); if (step == 8) previous.release() }
            }, step * 2L)
        }
    }
    @ReactMethod @Synchronized fun playPreparedGuitar(key: String) {
        if (!instrumentPlaybackActive || recorder != null) return
        val bytes = guitarPcm[key] ?: return
        val prepared = try { preparedGuitars.remove(key) ?: guitarTrack(bytes) } catch (_: Exception) { return }
        val previous = guitar
        guitar = null
        fadeGuitar(previous)
        stopPlayback()
        try {
            guitar = prepared
            prepared.play()
        } catch (_: Exception) { guitar?.release(); guitar = null; return }
        replenishGuitar(key, bytes)
    }
    @Synchronized override fun onHostResume() { instrumentPlaybackActive = !invalidated && context.lifecycleState == LifecycleState.RESUMED }
    @Synchronized override fun onHostPause() {
        instrumentPlaybackActive = false
        finishTake(); stopPlayback()
        if (!invalidated && context.hasActiveReactInstance()) emit("playbackInterrupted")
    }
    @Synchronized override fun handleMemoryPressure(level: Int) {
        // UI_HIDDEN alone is an ordinary app switch. Keep that return path warm.
        if (level < ComponentCallbacks2.TRIM_MEMORY_BACKGROUND || invalidated || instrumentPlaybackActive ||
            context.lifecycleState == LifecycleState.RESUMED) return
        clearGuitars()
        GuitarRender.clear()
        if (context.hasActiveReactInstance()) {
            context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit("memoryWarning", null)
        }
    }
    @Synchronized private fun clearGuitars() {
        sampleGeneration++
        preparedGuitars.values.forEach { it.release() }
        preparedGuitars.clear(); guitarPcm.clear(); preparingGuitars.clear()
    }
    @Synchronized override fun onHostDestroy() { instrumentPlaybackActive = false; finishTake(); stopPlayback() }
    @Synchronized override fun invalidate() {
        invalidated = true
        instrumentPlaybackActive = false
        memoryRouter?.removeMemoryPressureListener(this)
        finishTake(); stopPlayback(); clearGuitars(); guitarMixer.close()
        worker.shutdown(); filesWorker.shutdown(); samplerWorker.shutdown(); drumWorker.shutdown()
        context.removeLifecycleEventListener(this)
        super.invalidate()
    }
    @ReactMethod fun addListener(name: String) {}
    @ReactMethod fun removeListeners(count: Int) {}
}

internal fun reserveRecordingFile(directory: File, songId: String, now: Long = System.currentTimeMillis()): File {
    var timestamp = now
    while (true) {
        val file = File(directory, "song-$songId-$timestamp.m4a")
        val partial = File(directory, "song-$songId-$timestamp.processing.m4a")
        val marker = File(directory, "song-$songId-$timestamp.interrupted")
        if (!partial.exists() && !marker.exists() && file.createNewFile()) return file
        check(timestamp < Long.MAX_VALUE) { "No available recording name" }
        timestamp++
    }
}

private class PolishedRecorder {
    private val rate = 44100
    // startTake catches construction failures, including denied microphone access.
    @Suppress("MissingPermission")
    private val capture = AudioRecord.Builder()
        .setAudioSource(MediaRecorder.AudioSource.MIC)
        .setAudioFormat(AudioFormat.Builder().setSampleRate(rate)
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build())
        .setBufferSizeInBytes(maxOf(rate, AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT) * 4))
        .build()
    @Volatile private var stopped = false

    @Synchronized private fun start() {
        check(!stopped)
        check(capture.state == AudioRecord.STATE_INITIALIZED)
        capture.startRecording()
        check(capture.recordingState == AudioRecord.RECORDSTATE_RECORDING)
    }
    @Synchronized fun stop() {
        stopped = true
        runCatching { capture.stop() }
    }
    fun release() { stop(); capture.release() }

    fun write(output: File, onStarted: () -> Unit, onCaptured: () -> Unit): Boolean {
        val effect = RecordingPolish(rate)
        val writer = MediaCodec.createEncoderByType("audio/mp4a-latm")
        var muxer: MediaMuxer? = null
        var muxing = false
        try {
            writer.configure(MediaFormat.createAudioFormat("audio/mp4a-latm", rate, 2).apply {
                setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                setInteger(MediaFormat.KEY_BIT_RATE, 192000)
                setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
            }, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            writer.start()
            val container = MediaMuxer(output.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            muxer = container
            var track = -1
            var encodedEnd = false
            var samples = 0L
            var lastProgress = System.nanoTime()
            val info = MediaCodec.BufferInfo()
            fun guardProgress() { check(System.nanoTime() - lastProgress < 30_000_000_000L) { "Audio encoding stalled" } }
            fun drain() {
                while (true) {
                    val index = writer.dequeueOutputBuffer(info, 0)
                    if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        track = container.addTrack(writer.outputFormat)
                        container.start()
                        muxing = true
                    } else if (index >= 0) {
                        if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                            check(muxing)
                            val bytes = writer.getOutputBuffer(index)!!
                            bytes.position(info.offset)
                            bytes.limit(info.offset + info.size)
                            container.writeSampleData(track, bytes, info)
                        }
                        encodedEnd = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                        writer.releaseOutputBuffer(index, false)
                        lastProgress = System.nanoTime()
                    } else break
                }
            }
            fun encode(bytes: ByteArray?, size: Int = bytes?.size ?: 0, end: Boolean = false) {
                var offset = 0
                while (true) {
                    drain()
                    guardProgress()
                    val index = writer.dequeueInputBuffer(1000)
                    if (index < 0) continue
                    val buffer = writer.getInputBuffer(index)!!
                    buffer.clear()
                    val count = minOf(size - offset, buffer.remaining() / 4 * 4)
                    check(count > 0 || end)
                    if (bytes != null) buffer.put(bytes, offset, count)
                    writer.queueInputBuffer(index, 0, count, samples * 1_000_000 / rate, if (end) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
                    samples += count / 4
                    offset += count
                    lastProgress = System.nanoTime()
                    if (end || offset >= size) break
                }
            }
            val pcm = ByteArray(16384)
            var size = 0
            fun append(left: Int, right: Int) {
                if (size == pcm.size) { encode(pcm, size); size = 0 }
                pcm[size++] = left.toByte()
                pcm[size++] = (left shr 8).toByte()
                pcm[size++] = right.toByte()
                pcm[size++] = (right shr 8).toByte()
            }
            val input = ShortArray(2048)
            var captured = 0L
            var interrupted = false
            start()
            onStarted()
            while (!stopped && captured < rate * 30L * 60 && output.length() < 50L * 1024 * 1024) {
                val count = try {
                    capture.read(input, 0, input.size, AudioRecord.READ_BLOCKING)
                } catch (error: Exception) {
                    if (!stopped && captured == 0L) throw error
                    if (!stopped) interrupted = true
                    break
                }
                if (count <= 0 && stopped) break
                if (count <= 0) {
                    check(captured > 0) { "Microphone capture failed: $count" }
                    interrupted = true
                    break
                }
                for (index in 0 until count) {
                    val stereo = effect.processStereo(input[index] / 32768.0)
                    append((stereo shr 16).toInt().toShort().toInt(), stereo.toShort().toInt())
                }
                captured += count
                drain()
            }
            stop()
            onCaptured()
            check(captured > 0)
            for (index in 0 until rate) {
                val stereo = effect.processStereo(0.0)
                val fade = minOf(1.0, (rate - index - 1) / (rate * .08))
                append(((stereo shr 16).toInt().toShort() * fade).toInt(), (stereo.toShort() * fade).toInt())
            }
            if (size > 0) encode(pcm, size)
            encode(null, end = true)
            while (!encodedEnd) { drain(); guardProgress(); Thread.sleep(2) }
            check(muxing)
            container.stop()
            muxing = false
            return interrupted
        } finally {
            runCatching { writer.stop() }
            writer.release()
            if (muxing) runCatching { muxer?.stop() }
            muxer?.release()
        }
    }
}
