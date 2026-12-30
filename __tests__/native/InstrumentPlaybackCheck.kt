/** Platform boundaries for extracted production instrument/lifecycle methods.
 * AudioTrack output, fade completion and worker dispatch are deterministic doubles;
 * no Android device audio or latency is measured here.
 */
enum class LifecycleState { BEFORE_CREATE, BEFORE_RESUME, RESUMED }

// Deterministic clocks and motor boundaries for the real UI-dispatch path.
object SystemClock {
    var now = 1000L
    fun uptimeMillis() = now
    fun elapsedRealtimeNanos() = now * 1_000_000L
}
object AudioAttributes { const val USAGE_MEDIA = 1 }
object ComponentCallbacks2 { const val TRIM_MEMORY_BACKGROUND = 40 }
class InstrumentMemoryRouter {
    var removed = false
    fun removeMemoryPressureListener(listener: Any) { removed = true }
}
object Settings {
    object System {
        const val HAPTIC_FEEDBACK_ENABLED = 1
        fun getInt(resolver: Unit, key: Int, default: Int) = 1
    }
}
object HapticFeedbackConstants {
    const val SEGMENT_TICK = 1
    const val SEGMENT_FREQUENT_TICK = 2
    const val KEYBOARD_TAP = 3
    const val CLOCK_TICK = 4
}
object VibrationEffect {
    const val EFFECT_TICK = 1
    const val DEFAULT_AMPLITUDE = -1
    fun createOneShot(duration: Long, amplitude: Int) = amplitude
}
class Vibrator {
    companion object { const val VIBRATION_EFFECT_SUPPORT_YES = 1 }
    val amplitudes = mutableListOf<Int>()
    fun hasVibrator() = true
    var amplitudeControl = true
    fun hasAmplitudeControl() = amplitudeControl
    fun areAllEffectsSupported(effect: Int) = VIBRATION_EFFECT_SUPPORT_YES
    fun vibrate(amplitude: Int, attributes: Unit) { amplitudes.add(amplitude) }
    fun vibrate(duration: Long, attributes: Unit) { amplitudes.add(-1) }
}
class InstrumentActivity {
    val window = this
    val decorView = this
    fun hasWindowFocus() = true
    fun performHapticFeedback(effect: Int) = false
}
class InstrumentContext(var lifecycleState: LifecycleState = LifecycleState.RESUMED) {
    val notifications = mutableListOf<String>()
    fun <T> getJSModule(type: Class<T>): T = type.cast(
        object : com.facebook.react.modules.core.DeviceEventManagerModule.RCTDeviceEventEmitter {
            override fun emit(name: String, params: com.facebook.react.bridge.WritableMap?) { notifications.add(name) }
        }
    )
    val currentActivity = InstrumentActivity()
    val contentResolver = Unit
    var connected = true
    var removed = false
    fun hasActiveReactInstance() = connected
    fun removeLifecycleEventListener(listener: Any) { removed = true }
}

class InstrumentTrack(val pcm: ByteArray) {
    companion object { const val SUCCESS = 0 }
    var released = false
    var playing = false
    var plays = 0
    var gain = 1f
    var head = 0
    fun setVolume(value: Float) { check(!released); gain = value }
    fun setPlaybackHeadPosition(value: Int): Int { check(!released && !playing); head = value; return SUCCESS }
    fun setLoopPoints(start: Int, end: Int, count: Int): Int {
        check(!playing && start == 0 && end > 0 && count == -1)
        return SUCCESS
    }
    fun play() { check(!released); playing = true; plays++ }
    fun playOnString(index: Int) = play()
    fun pause() { check(!released); playing = false }
    fun release() { check(!released) { "AudioTrack released twice" }; released = true; playing = false }
}

class InstrumentWorker {
    private val pending = ArrayDeque<() -> Unit>()
    val queue get() = pending
    var closed = false
    var submitted = 0
    fun execute(work: () -> Unit) {
        if (closed || pending.size >= 32) throw java.util.concurrent.RejectedExecutionException()
        submitted++
        pending.addLast(work)
    }
    fun post(work: () -> Unit) = execute(work)
    fun shutdown() { closed = true }
    fun drain() { while (pending.isNotEmpty()) pending.removeFirst().invoke() }
}

class InstrumentAudioManager {
    var abandoned = 0
    fun abandonAudioFocus(listener: Any) { abandoned++ }
}
internal class InstrumentMixer {
    val batches = mutableListOf<List<com.freetune.GuitarScoreNote>>()
    val canceled = mutableListOf<Double>()
    val pausedScores = mutableListOf<Double>()
    fun pauseScoreNotes(id: Double) { pausedScores.add(id) }
    var stops = 0
    fun scheduleScoreNotes(id: Double, elapsed: Double, notes: List<com.freetune.GuitarScoreNote>) { batches.add(notes) }
    var kept = doubleArrayOf()
    val transferred = mutableListOf<Triple<Double, Int, Double>>()
    fun cancelScoreNotes(id: Double, keepAtMs: DoubleArray = doubleArrayOf()) { canceled.add(id); kept = keepAtMs }
    fun releaseScoreString(id: Double, index: Int, atMs: Double) { transferred.add(Triple(id, index, atMs)) }
    fun stopString(index: Int) {}
    var clickImpact: ((Float) -> Unit)? = null
    var clickSamples = emptyList<ByteArray>()
    fun startClick(samples: Array<ByteArray>, gains: FloatArray, beatMs: Double, division: Int, beats: Int,
                   accent: Boolean, pulse: Double, delayMs: Double, impact: ((Float) -> Unit)?): Boolean {
        clickSamples = samples.toList()
        clickImpact = impact
        return true
    }
    fun stopClick() { clickSamples = emptyList(); clickImpact = null }
    fun stopScore() { stops++ }
    fun close() {}
}

open class InstrumentModule(val context: InstrumentContext) {
    var recorder: Any? = null
    var player: InstrumentTrack? = null
    var cue: InstrumentTrack? = null
    var guitar: InstrumentTrack? = null
    var metronome: InstrumentTrack? = null
    var drumGroove: InstrumentTrack? = null
    var drumOffsetFrames = 0
    var drumGeneration = 0L
    var drumGain = 0f
    val drumWorker = InstrumentWorker()
    var sampleGeneration = 0L
    val memoryRouter = InstrumentMemoryRouter()
    var recordedMetronomeBeat: InstrumentTrack? = null
    val recordedMetronomeBeats = mutableMapOf<String, InstrumentTrack>()
    val metronomeBeats = mutableMapOf<Int, InstrumentTrack>()
    val guitarStrings = mutableMapOf<Int, InstrumentTrack>()
    val instrumentSampleRate = 48000
    internal val guitarMixer = InstrumentMixer()
    val guitarPcm = linkedMapOf<String, ByteArray>()
    var guitarKeyLimit = 32
    val preparedGuitars = linkedMapOf<String, InstrumentTrack>()
    val preparingGuitars = mutableSetOf<String>()
    var onCreateGuitar: (() -> Unit)? = null
    val tracks = mutableListOf<InstrumentTrack>()
    val worker = InstrumentWorker()
    val filesWorker = InstrumentWorker()
    val samplerWorker = InstrumentWorker()
    var instrumentPlaybackActive = context.lifecycleState == LifecycleState.RESUMED
    var invalidated = false
    val audioManager = InstrumentAudioManager()
    val focusListener = Any()
    val events = mutableListOf<String>()
    private val fades = ArrayDeque<() -> Unit>()
    fun emit(state: String) { events.add(state) }
    var guitarClickGeneration = 0L
    var directClickGeneration = 0L
    val hapticHandler = InstrumentWorker()
    val guitarVibrator = Vibrator()
    val guitarTouchAttributes = Unit
    var lastGuitarAttack = -100L
    var lastGuitarImpact = -100L
    fun finishTake() { recorder = null }
    fun pcmTrack(bytes: ByteArray, rate: Int, channels: Int, offset: Int = 0, usage: Int = 1): InstrumentTrack =
        InstrumentTrack(bytes).also { tracks.add(it) }
    fun guitarTrack(bytes: ByteArray): InstrumentTrack {
        onCreateGuitar?.invoke()
        return pcmTrack(bytes, 22050, 1)
    }
    fun fadeGuitar(previous: InstrumentTrack?, volume: Float = 1f) {
        if (previous != null) fades.addLast { previous.release() }
    }
    fun finishFades() { while (fades.isNotEmpty()) fades.removeFirst().invoke() }
    open fun onHostResume() {}
    open fun onHostPause() {}
    open fun onHostDestroy() {}
    open fun handleMemoryPressure(level: Int) {}
    open fun invalidate() {}
}

private fun checkInstrumentAssets(root: java.io.File) {
    // FLAC STREAMINFO contains the digest of the original interleaved PCM.
    val digest = java.security.MessageDigest.getInstance("MD5")
    val recording = Regex("fw?:([A-Za-z0-9+/=]+)")
    var checked = 0
    for (bank in listOf("bass", "metronome/yamaha-kit-hits.json", "guitar-live-strokes")) {
        val before = checked
        for (file in root.resolve(bank).walk().filter { it.extension == "json" }) {
            for (hit in recording.findAll(file.readText())) {
                val data = hit.groupValues[1]
                val flac = java.util.Base64.getDecoder().decode(data)
                val rate = java.nio.ByteBuffer.wrap(flac).getInt(18) ushr 12
                val sample = when (bank) {
                    "bass" -> "bass-flac:50854:1:$data"
                    "guitar-live-strokes" -> "fw:$data"
                    else -> "drum-flac:$rate:100:$data"
                }
                val wave = instrumentSample(sample)
                val info = java.nio.ByteBuffer.wrap(wave).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                check(info.getInt(24) == (if (bank == "bass") 50854 else rate))
                check(info.getInt(40) == wave.size - 44)
                digest.update(wave, 44, wave.size - 44)
                check(digest.digest().contentEquals(flac.copyOfRange(26, 42))) { file.name }
                checked++
            }
        }
        check(checked > before) { "No FLAC samples found in $bank" }
    }
    println("Production Android sampler verified $checked recordings against their original PCM.")
}

private fun checkDrumCache(root: java.io.File) {
    class Rows(val items: List<Any>) : com.facebook.react.bridge.ReadableArray {
        override fun size() = items.size
        override fun getDouble(index: Int) = (items[index] as Number).toDouble()
        override fun getMap(index: Int) = items[index] as com.facebook.react.bridge.ReadableMap
        override fun getArray(index: Int) = items[index] as Rows
    }
    class Fields(val fields: Map<String, Any>) : com.facebook.react.bridge.ReadableMap {
        override fun hasKey(key: String) = key in fields
        override fun getString(key: String) = fields.getValue(key) as String
        override fun getDouble(key: String) = (fields.getValue(key) as Number).toDouble()
        override fun getInt(key: String) = getDouble(key).toInt()
        override fun getArray(key: String) = fields.getValue(key) as Rows
    }
    val kit = root.resolve("metronome/yamaha-kit-hits.json").readText()
    val samples = Regex("f:([A-Za-z0-9+/=]+)").findAll(kit).map {
        val data = it.groupValues[1]
        val rate = java.nio.ByteBuffer.wrap(java.util.Base64.getDecoder().decode(data)).getInt(18) ushr 12
        Fields(mapOf("data" to data, "rate" to rate))
    }.toList()
    check(samples.isNotEmpty())
    val file = java.io.File.createTempFile("drum-cache-", ".bin")
    try {
        for (rate in listOf(22050, 44100, 48000)) {
            val frames = 17031
            val hits = samples.indices.map { Rows(listOf(it, frames - it, 15000, 0.75)) }
            fun plan(events: List<Rows>) = Fields(mapOf(
                "samples" to Rows(samples), "events" to Rows(events), "frames" to frames, "rate" to rate
            ))
            val original = plan(hits)
            val expected = checkNotNull(com.freetune.DrumMix.mix(original) { false })
            check(com.freetune.DrumMix.mix(original, file) { false } == expected)
            // A hit must not rewrite the cached file.
            check(file.setLastModified(1000000000000L))
            val saved = file.lastModified()
            check(com.freetune.DrumMix.mix(original, file) { false } == expected)
            check(file.lastModified() == saved)
            check(com.freetune.DrumMix.mix(original, file) { true } == null)
            java.io.RandomAccessFile(file, "rw").use {
                it.seek(120)
                val value = it.read()
                it.seek(120)
                it.write(value xor 1)
            }
            check(com.freetune.DrumMix.mix(original, file) { false } == expected)
            val changed = plan(hits.drop(1))
            val different = checkNotNull(com.freetune.DrumMix.mix(changed) { false })
            check(different != expected && com.freetune.DrumMix.mix(changed, file) { false } == different)
        }
    } finally { file.delete() }
}

private fun checkDrumChanges() {
    val module = PerformanceAudio(InstrumentContext())
    val wave = java.util.Base64.getEncoder().encodeToString(com.freetune.instrumentWave(16000, 8000).array())
    val now = SystemClock.now
    module.startDrumGroove(wave, 0.8)
    module.drumWorker.drain()
    val first = checkNotNull(module.drumGroove)
    module.startDrumGrooveAt(wave, 0.9, 1.95)
    module.updateDrumGroove(0.4, 0.0)
    check(first.playing && !first.released)
    SystemClock.now += 120
    module.drumWorker.drain()
    val second = checkNotNull(module.drumGroove)
    check(first.released && second.playing && second.head == 560 && second.gain == 0.4f)
    module.startDrumGroove("AAAA", 0.5)
    module.drumWorker.drain()
    check(second.playing && module.drumGroove === second)
    module.startDrumGroove(wave, 0.8)
    module.stopDrumGroove()
    module.drumWorker.drain()
    check(second.released && module.drumGroove == null)
    module.invalidate()
    check(module.drumWorker.closed)
    SystemClock.now = now
}

private fun checkBackgroundTrim() {
    val context = InstrumentContext()
    val module = PerformanceAudio(context)
    val wave = java.util.Base64.getEncoder().encodeToString(ByteArray(48))
    val results = mutableListOf<Any>()
    val promise = object : com.facebook.react.bridge.Promise {
        override fun resolve(value: Any) { results.add(value) }
    }
    module.prepareFingering("first", wave, promise)
    module.samplerWorker.drain()
    module.handleMemoryPressure(40)
    module.prepareFingering("pending", wave, promise)
    context.lifecycleState = LifecycleState.BEFORE_RESUME
    module.onHostPause()
    module.handleMemoryPressure(20)
    check(module.guitarPcm.containsKey("first") && context.notifications.isEmpty())
    module.handleMemoryPressure(40)
    module.samplerWorker.drain()
    check(context.notifications == listOf("memoryWarning"))
    check(module.guitarPcm.isEmpty() && module.preparedGuitars.isEmpty())
    check(results == listOf(true, false))
    context.lifecycleState = LifecycleState.RESUMED
    module.onHostResume()
    module.prepareFingering("first", wave, promise)
    module.samplerWorker.drain()
    check(results.last() == true)
    module.invalidate()
    check(module.memoryRouter.removed)
}

fun main(args: Array<String>) {
    checkInstrumentAssets(java.io.File(args.single()))
    checkDrumCache(java.io.File(args.single()))
    checkDrumChanges()
    checkBackgroundTrim()
    checkGuitarMixer()
    run {
        val module = PerformanceAudio(InstrumentContext())
        val pcm = byteArrayOf(1)
        val keys = object : com.facebook.react.bridge.ReadableArray {
            override fun size() = 3
            override fun getString(index: Int) = "click-$index"
            override fun getDouble(index: Int) = 1.0
            override fun getMap(index: Int) = null
        }
        val answers = mutableListOf<Any>()
        val promise = object : com.facebook.react.bridge.Promise {
            override fun resolve(value: Any) { answers.add(value) }
        }
        fun start(vibration: Boolean = true) = module.startGuitarClick(keys, keys, 500.0, 2.0, 4.0, true, 0.0, 0.0, vibration, promise)
        start()
        check(answers.last() == false)
        repeat(3) { module.guitarPcm["click-$it"] = pcm }
        start(false)
        check(answers.last() == true && module.guitarMixer.clickImpact == null)
        start()
        check(module.guitarMixer.clickSamples.all { it === pcm } && module.guitarMixer.clickImpact != null)
        val downbeat = "metronome:wood:accent:guitar-click"
        module.guitarPcm[downbeat] = pcm
        fun direct() = module.playDynamicGuitarString(downbeat, 6, 0.0, 0.82)
        fun pluck() = module.playDynamicGuitarString("click-0", 1, 0.2, 1.0)
        for (amplitudeControl in listOf(true, false)) {
            val motor = module.guitarVibrator
            motor.amplitudeControl = amplitudeControl
            motor.amplitudes.clear()
            SystemClock.now += 1000
            pluck()
            module.hapticHandler.drain()
            SystemClock.now += 5
            direct()
            start() // the synchronous handoff must retain the pending first beat
            module.hapticHandler.drain()
            check(motor.amplitudes.size == 2 && (!amplitudeControl || motor.amplitudes.last() == 196)) {
                "A recent string masked the directly dispatched downbeat"
            }
            SystemClock.now += 300
            pluck()
            module.hapticHandler.drain()
            SystemClock.now += 5
            val oldBeat = module.guitarMixer.clickImpact!!
            oldBeat(0.48f)
            module.hapticHandler.drain()
            check(motor.amplitudes.size == 4 && (!amplitudeControl || motor.amplitudes.last() == 115)) {
                "A recent string masked a native-clock main beat"
            }
            SystemClock.now += 46
            pluck()
            module.hapticHandler.drain()
            check(motor.amplitudes.size == 4) { "A string overrode the meter in the recovery window" }
            direct()
            oldBeat(0.48f)
            module.stopGuitarClick()
            start()
            oldBeat(0.48f)
            module.hapticHandler.drain()
            check(motor.amplitudes.size == 4) { "Stopped clicks reached the vibrator" }
            module.guitarMixer.clickImpact!!(0.48f)
            SystemClock.now += 41
            module.hapticHandler.drain()
            check(motor.amplitudes.size == 4) { "A delayed UI callback replayed an expired beat" }
        }
        module.guitarPcm.clear()
        check(module.guitarMixer.clickSamples.size == 3) { "Active clock lost its prepared PCM on eviction" }
        module.onHostPause()
        check(module.guitarMixer.clickSamples.isEmpty())
        start()
        check(answers.last() == false)
    }
    run {
        val module = PerformanceAudio(InstrumentContext())
        val bytes = byteArrayOf(1)
        module.guitarPcm["ready"] = bytes
        val notes = object : com.facebook.react.bridge.ReadableArray {
            override fun size() = 3
            override fun getDouble(index: Int): Double = if (index == 0) 48.125 else error("Wrong bridge type")
            override fun getMap(index: Int) = object : com.facebook.react.bridge.ReadableMap {
                override fun getString(key: String): String = when (index) {
                    0 -> "ready"
                    1 -> "unavailable"
                    else -> error("Wrong bridge type")
                }
                override fun getInt(key: String) = 4
                override fun getDouble(key: String) = when (key) { "string" -> 4.0; "atMs" -> 48.125; else -> 57.5 }
                override fun hasKey(key: String) = true
                override fun getArray(key: String): com.facebook.react.bridge.ReadableArray? = null
            }
        }
        module.scheduleScoreNotes(1.0, 20.0, notes)
        check(module.guitarMixer.batches.single().single() == com.freetune.GuitarScoreNote(4, 48.125, 57.5, bytes))
        module.cancelScoreNotes(1.0, notes)
        check(module.guitarMixer.canceled == listOf(1.0) && module.guitarMixer.kept.toList() == listOf(48.125, -1.0, -1.0))
        module.releaseScoreString(1.0, 4, 48.125)
        check(module.guitarMixer.transferred.single() == Triple(1.0, 4, 48.125))
        module.pauseScoreNotes(1.0)
        check(module.guitarMixer.pausedScores.single() == 1.0)
        module.onHostPause()
        check(module.guitarMixer.stops == 1)
        module.scheduleScoreNotes(2.0, 0.0, notes)
        check(module.guitarMixer.batches.size == 1 && module.guitarMixer.canceled.last() == 2.0) {
            "Background score request was not invalidated"
        }
    }
    // A callback from a released MediaPlayer may already be queued when a
    // new recording starts. It must not release the new player or emit an error.
    run {
        val module = PerformanceAudio(InstrumentContext())
        val first = InstrumentTrack(byteArrayOf(1)).apply { play() }
        module.player = first
        module.stopPlayback()
        val next = InstrumentTrack(byteArrayOf(2)).apply { play() }
        module.player = next
        module.events.clear()
        val finish = module.javaClass.getDeclaredMethod(
            "finishTakePlayback", InstrumentTrack::class.java, java.lang.Boolean.TYPE
        ).apply { isAccessible = true }
        finish.invoke(module, first, false)
        finish.invoke(module, first, true)
        check(module.player === next && next.playing && !next.released)
        check(module.events.isEmpty()) { "Stale playback callback escaped its owner" }
        finish.invoke(module, next, false)
        check(module.player == null && next.released && module.events == listOf("stopped"))
        val failed = InstrumentTrack(byteArrayOf(3)).apply { play() }
        module.player = failed
        module.events.clear()
        finish.invoke(module, failed, true)
        check(failed.released && module.events == listOf("stopped", "error"))
        module.invalidate()
    }
    // RN addLifecycleEventListener queues onHostResume when attached to a
    // resumed context. Its callback can arrive after onHostPause changed state.
    run {
        val context = InstrumentContext()
        val module = PerformanceAudio(context)
        module.guitarPcm["a"] = byteArrayOf(1)
        module.playGuitarString("a", 0)
        module.playMetronomeBeat(2.0, 0.7)
        context.lifecycleState = LifecycleState.BEFORE_RESUME
        module.onHostPause()
        val created = module.tracks.size
        val submitted = module.samplerWorker.submitted
        module.onHostResume() // delayed callback posted before the pause
        check(!module.instrumentPlaybackActive) { "Stale resume re-enabled instrument playback in background" }
        module.playGuitarString("a", 0)
        module.playMetronomeBeat(2.0, 0.7)
        check(module.tracks.size == created && module.samplerWorker.submitted == submitted)
        check(module.guitarStrings.isEmpty() && module.metronomeBeats.isEmpty())
        check(module.events == listOf("playbackInterrupted"))
        context.lifecycleState = LifecycleState.RESUMED
        module.onHostResume()
        check(module.tracks.none { it.playing }) { "Resume must not start audio itself" }
        module.playGuitarString("a", 0)
        module.playMetronomeBeat(2.0, 0.7)
        check(module.guitarStrings[0]?.playing == true && module.metronomeBeats[2]?.playing == true)
        module.invalidate()
        module.samplerWorker.drain()
        module.finishFades()
        check(module.tracks.all { it.released })
    }
    // Clicks reuse a bounded cache, and their stop must not mute guitar voices.
    run {
        val module = PerformanceAudio(InstrumentContext())
        module.guitarPcm["a"] = byteArrayOf(1)
        module.playGuitarString("a", 0)
        val string = module.guitarStrings.getValue(0)
        repeat(120) { module.playMetronomeBeat((it % 3).toDouble(), 0.7) }
        check(module.metronomeBeats.size == 3 && module.tracks.size == 4)
        check(module.metronomeBeats.values.all { it.plays == 40 && it.gain == 0.7f })
        module.stopMetronomeBeats()
        check(string.playing && module.metronomeBeats.values.none { it.playing })
        check(module.metronomeBeats.values.none { it.released })
        module.playMetronomeBeat(9.0, 2.0)
        check(module.metronomeBeats.getValue(2).gain == 1f && module.tracks.size == 4)
        for (invalid in listOf(Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY)) {
            module.playMetronomeBeat(invalid, 0.7)
            module.playMetronomeBeat(2.0, invalid)
        }
        module.playMetronomeBeat(2.0, 0.0)
        check(module.metronomeBeats.getValue(2).plays == 41)
        module.invalidate()
        module.samplerWorker.drain()
        module.finishFades()
        check(module.tracks.all { it.released })
    }
    // Replenishing/retriggering never reuses the currently sounding track.
    // A late release owns only the old voice, including on the same string/key.
    run {
        val module = PerformanceAudio(InstrumentContext())
        module.guitarPcm["a"] = byteArrayOf(1)
        module.guitarPcm["b"] = byteArrayOf(2)
        module.playGuitarString("a", 0)
        val first = module.guitarStrings.getValue(0)
        module.samplerWorker.drain()
        module.playGuitarString("a", 0)
        val second = module.guitarStrings.getValue(0)
        check(first !== second)
        module.playGuitarString("b", 5)
        val other = module.guitarStrings.getValue(5)
        module.stopGuitarString(0)
        module.playGuitarString("a", 0)
        val latest = module.guitarStrings.getValue(0)
        module.finishFades()
        check(first.released && second.released && !latest.released && latest.playing && other.playing)
        module.samplerWorker.drain()
        module.invalidate()
        module.samplerWorker.drain()
        module.finishFades()
        check(module.tracks.all { it.released })
    }
    // Pending cache work after invalidate must not allocate tracks or submit
    // new work, and even a late resume on a resumed context cannot revive it.
    run {
        val module = PerformanceAudio(InstrumentContext())
        module.guitarPcm["a"] = byteArrayOf(1)
        module.playGuitarString("a", 0)
        module.invalidate()
        val created = module.tracks.size
        val submitted = module.samplerWorker.submitted
        module.onHostResume()
        module.playGuitarString("a", 0)
        module.playMetronomeBeat(2.0, 1.0)
        module.samplerWorker.drain()
        module.finishFades()
        check(module.invalidated && !module.instrumentPlaybackActive && module.context.removed)
        check(module.samplerWorker.closed && module.samplerWorker.submitted == submitted && module.tracks.size == created)
        check(module.preparedGuitars.isEmpty() && module.guitarPcm.isEmpty() && module.tracks.all { it.released })
    }
    // A hot preview starts immediately; rebuilding its spare voice cannot
    // block pause, navigation or another native audio command behind the lock.
    run {
        val module = PerformanceAudio(InstrumentContext())
        val bytes = byteArrayOf(1)
        module.guitarPcm["preview"] = bytes
        module.preparedGuitars["preview"] = module.guitarTrack(bytes)
        module.playPreparedGuitar("preview")
        check(module.guitar?.playing == true && module.tracks.size == 1)
        check(module.samplerWorker.submitted == 1)
        module.onCreateGuitar = {
            check(!Thread.holdsLock(module)) { "Spare voice allocation held the audio/lifecycle lock" }
        }
        module.samplerWorker.drain()
        check(module.preparedGuitars.containsKey("preview") && module.tracks.size == 2)
        module.invalidate()
        module.finishFades()
        check(module.tracks.all { it.released })
    }
    // Rapid taps enqueue at most one spare per key, and a voice completed
    // after invalidation is released instead of resurrecting the native cache.
    run {
        val module = PerformanceAudio(InstrumentContext())
        module.guitarPcm["a"] = byteArrayOf(1)
        repeat(20) { module.playGuitarString("a", 0) }
        check(module.samplerWorker.submitted == 1)
        module.onCreateGuitar = {
            check(!Thread.holdsLock(module))
            module.invalidate()
        }
        module.samplerWorker.drain()
        module.finishFades()
        check(module.preparedGuitars.isEmpty() && module.preparingGuitars.isEmpty())
        check(module.tracks.all { it.released })
    }
    // A newly decoded fingering is not advertised as ready until worker
    // allocation finishes; repeated queued requests reuse the first result.
    run {
        val module = PerformanceAudio(InstrumentContext())
        val answers = mutableListOf<Any>()
        val promise = object : com.facebook.react.bridge.Promise {
            override fun resolve(value: Any) { answers.add(value) }
        }
        val wave = java.util.Base64.getEncoder().encodeToString(ByteArray(48))
        module.onCreateGuitar = { check(!Thread.holdsLock(module)) }
        module.prepareFingering("cold", wave, promise)
        module.prepareFingering("cold", wave, promise)
        check(answers.isEmpty() && module.tracks.isEmpty())
        module.samplerWorker.drain()
        check(answers == listOf(true, true) && module.tracks.size == 1)
        module.prepareFingering("cold", "", promise)
        check(answers == listOf(true, true, true))
        module.invalidate()
        module.finishFades()
        check(module.tracks.all { it.released })
    }
    for (count in listOf(29, 36, 60)) {
        val module = PerformanceAudio(InstrumentContext())
        module.setScoreSampleCount(count)
        val promise = object : com.facebook.react.bridge.Promise {
            override fun resolve(value: Any) { check(value == true) }
        }
        val wave = java.util.Base64.getEncoder().encodeToString(ByteArray(48))
        repeat(count + 4) {
            module.prepareFingering("wide-$it", wave, promise)
            module.samplerWorker.drain()
        }
        check(module.guitarPcm.size == count + 4) { "Lost samples before wide chord: ${module.guitarPcm.size}/${count + 4}" }
        module.setScoreSampleCount(0)
        check(module.guitarPcm.size == 32)
        module.invalidate()
        module.finishFades()
        check(module.tracks.all { it.released })
    }
    run {
        val module = PerformanceAudio(InstrumentContext())
        val answers = mutableListOf<Any>()
        val promise = object : com.facebook.react.bridge.Promise {
            override fun resolve(value: Any) { answers.add(value) }
        }
        val wave = java.util.Base64.getEncoder().encodeToString(ByteArray(48))
        module.onCreateGuitar = {
            check(!Thread.holdsLock(module))
            module.invalidate()
        }
        module.prepareFingering("cancelled", wave, promise)
        module.samplerWorker.drain()
        check(answers == listOf(false) && module.preparedGuitars.isEmpty())
        check(module.tracks.all { it.released })
    }
    // A pending long recording job uses a separate queue and cannot delay a
    // first fingering/strum while its recording is being finalized.
    run {
        val module = PerformanceAudio(InstrumentContext())
        var recordingFinished = false
        var ready = false
        module.worker.execute { recordingFinished = true }
        val wave = java.util.Base64.getEncoder().encodeToString(ByteArray(48))
        module.prepareFingering("independent", wave, object : com.facebook.react.bridge.Promise {
            override fun resolve(value: Any) { ready = value == true }
        })
        module.samplerWorker.drain()
        check(ready && !recordingFinished)
        module.invalidate()
        check(module.worker.closed && module.samplerWorker.closed)
        module.worker.drain()
        check(recordingFinished)
    }
    // Saturated preparation remains bounded: resolve rather than leave a
    // pending JS promise, and do not leak the deduplication marker.
    run {
        val module = PerformanceAudio(InstrumentContext())
        repeat(32) { module.samplerWorker.execute {} }
        val answers = mutableListOf<Any>()
        module.prepareFingering("overflow", "AAAA", object : com.facebook.react.bridge.Promise {
            override fun resolve(value: Any) { answers.add(value) }
        })
        check(answers == listOf(false))
        module.guitarPcm["a"] = byteArrayOf(1)
        // Its spare may have just been consumed by the previous pluck; the
        // resident PCM is still playable even with the preparation queue full.
        module.prepareFingering("a", "", object : com.facebook.react.bridge.Promise {
            override fun resolve(value: Any) { answers.add(value) }
        })
        check(answers == listOf(false, true)) { "Resident pluck waited for a saturated worker" }
        module.playGuitarString("a", 0)
        check(module.guitarStrings[0]?.playing == true && module.preparingGuitars.isEmpty())
        module.invalidate()
        module.samplerWorker.drain()
        module.finishFades()
        check(module.tracks.all { it.released })
    }
    // The transport warms twelve distinct notes in order. Its earliest note
    // must remain a ready voice rather than being evicted by later lookahead.
    run {
        val module = PerformanceAudio(InstrumentContext())
        val wave = java.util.Base64.getEncoder().encodeToString(ByteArray(48))
        repeat(12) { index ->
            var ready = false
            module.prepareFingering("window-$index", wave, object : com.facebook.react.bridge.Promise {
                override fun resolve(value: Any) { ready = value == true }
            })
            module.samplerWorker.drain()
            check(ready)
        }
        check(module.preparedGuitars.size == 12)
        check(module.preparedGuitars.containsKey("window-0"))
        val created = module.tracks.size
        module.onCreateGuitar = { check(!Thread.holdsLock(module)) { "Lookahead's first note fell back to a cold allocation" } }
        module.playGuitarString("window-0", 0)
        check(module.tracks.size == created && module.guitarStrings[0]?.playing == true)
        module.samplerWorker.drain()
        module.prepareFingering("window-12", wave, object : com.facebook.react.bridge.Promise {
            override fun resolve(value: Any) { check(value == true) }
        })
        module.samplerWorker.drain()
        check(module.preparedGuitars.size == 12)
        module.invalidate()
        module.finishFades()
        check(module.tracks.all { it.released })
    }
    println("Production Android instrument checks passed: stale lifecycle callbacks, click cache/ownership, rapid string retriggers and queued invalidate cleanup (deterministic audio/worker boundaries).")
}

private fun checkGuitarMixer() {
    fun wave(rate: Int = 48000, frames: Int = 2048, channels: Int = 1, sample: (Int, Int) -> Int = { _, _ -> 1000 }): ByteArray {
        val pcm = java.nio.ByteBuffer.allocate(44 + frames * channels * 2).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        pcm.putShort(22, channels.toShort()); pcm.putInt(24, rate); pcm.putShort(34, 16)
        for (frame in 0 until frames) for (channel in 0 until channels)
            pcm.putShort(44 + (frame * channels + channel) * 2, sample(frame, channel).toShort())
        return pcm.array()
    }
    // Compare the solo mono path with the general stereo mixer using
    // identical samples, including a retrigger, release and partial tail.
    for (rate in listOf(22050, 44100, 48000, 96000)) {
        fun output(channels: Int): List<Short> {
            val mix = com.freetune.GuitarMix(rate)
            val bytes = wave(rate, 3107, channels) { f, _ -> (f * 10007 % 65536) - 32768 }
            fun pick() = com.freetune.GuitarVoice(mix, bytes).apply {
                setVolume(0.217f)
                playOnString(1)
            }
            pick()
            return buildList {
                for (frames in listOf(1, 272, 513, 2016, 1101, 80)) {
                    if (frames == 513) pick()
                    addAll(ShortArray(frames * 2).also { mix.render(it) }.toList())
                }
                check(!mix.sounding())
            }
        }
        check(output(1) == output(2)) { "Solo PCM mismatch at $rate Hz" }
    }
    run {
        val mix = com.freetune.GuitarMix(48000)
        val pcm = wave(frames = 48000)
        fun event(at: Double, end: Double) = com.freetune.GuitarScoreNote(0, at, end, pcm)
        mix.schedule(1.0, 0.0, listOf(event(3200.0, 3800.0), event(4101.0, 4300.0), event(0.0, 60001.0)))
        fun render(frames: Int) = ShortArray(2 * frames).also { mix.render(it) }
        check(render(153600).all { it == 0.toShort() })
        check(render(28800).all { it in 218..221 }) { "A ringing string was lost during a JS stall" }
        render(1024)
        check(render(28800).all { it == 0.toShort() })
    }
    for (invalid in listOf(ByteArray(44), wave().copyOf(47), wave(rate = 0))) {
        check(runCatching { com.freetune.GuitarVoice(com.freetune.GuitarMix(48000), invalid) }.isFailure)
    }
    // Overlapping six-string down/up strokes and isolated fingerpicks continue
    // across beat boundaries without any more clock commands from JS. Subtract
    // an identical guitar-only mix and check every stereo sample of every click.
    for (rate in listOf(32000, 44100, 48000, 96000)) {
        val mix = com.freetune.GuitarMix(rate)
        val guitarOnly = com.freetune.GuitarMix(rate)
        val clicks = Array(3) { kind -> wave(rate, 16, 2) { f, channel ->
            if (f == 0) (kind + 1) * (if (channel == 0) 4000 else -3200) else 0
        } }
        val period = rate * 60.0 / (197 * 3)
        val count = 24
        val first = rate * 15.625 / 1000
        val frameAt = { n: Int -> Math.round(first + n * period).toInt() }
        val gains = floatArrayOf(0.25f, 0.5f, 0.75f)
        val mainImpacts = mutableListOf<Float>()
        check(mix.startClick(clicks, gains, 60000.0 / 197, 3, 4, true, 1.0, 15.625, mainImpacts::add))
        val expected = (0 until count).associate { n ->
            val pulse = n + 1
            frameAt(n) to (if (pulse % 3 != 0) 0 else if (pulse % 12 == 0) 2 else 1)
        }
        val direction = listOf(0, 1, 2, 3, 4, 5, 5, 4, 3, 2, 1, 0, 5, 2, 4, 1)
        val strings = Array(6) { index -> wave(rate, rate / 6, 2) { f, channel -> (f * (index + 3) % 400) - 200 + channel * 12 } }
        var cursor = 0
        var pick = 0
        while (cursor < frameAt(count)) {
            val string = direction[pick % direction.size]
            com.freetune.GuitarVoice(mix, strings[string]).playOnString(string)
            com.freetune.GuitarVoice(guitarOnly, strings[string]).playOnString(string)
            val frames = minOf(rate / (if (pick % 16 < 12) 110 else 13) + 3, frameAt(count) - cursor)
            val out = ShortArray(frames * 2)
            val guitar = ShortArray(frames * 2)
            mix.render(out)
            guitarOnly.render(guitar)
            for (i in out.indices) {
                val kind = expected[cursor + i / 2]
                val click = if (kind == null) 0 else ((kind + 1) * (if (i % 2 == 0) 4000 else -3200) * gains[kind]).toInt()
                // Quantizing a sum that changes sign can differ by one PCM16 unit
                // from summing two independently quantized samples.
                val difference = out[i] - guitar[i]
                check(kotlin.math.abs(difference - click) <= if (click == 0) 0 else 1) {
                    "Expected click $click, got $difference at ${cursor + i / 2} ($rate Hz)"
                }
            }
            cursor += frames
            pick++
        }
        check(mainImpacts == (1..8).map { if (it % 4 == 0) 0.82f else 0.48f })
        mix.stopClick()
        val rest = ShortArray(rate * 2)
        val live = ShortArray(rate * 2)
        mix.render(rest)
        guitarOnly.render(live)
        check(rest.contentEquals(live)) { "Stopping clicks muted a ringing guitar string" }
    }
    run {
        val mix = com.freetune.GuitarMix(48000)
        val direct = wave(frames = 32000) { _, _ -> 1000 }
        val clicks = Array(3) { wave(frames = 8) { f, _ -> if (f == 0) 1200 else 0 } }
        val haptics = mutableListOf<Float>()
        com.freetune.GuitarVoice(mix, direct).playOnString(6)
        check(mix.startClick(clicks, floatArrayOf(1f, 1f, 1f), 250.0, 2, 4, true, 1.0, 125.0, null))
        val first = ShortArray(6000 * 2).also(mix::render)
        check(first.all { it.toInt() == 1000 }) { "Starting the clock cut its directly played downbeat" }
        val next = ShortArray(12000 * 2).also(mix::render)
        check(next[0].toInt() == 2200 && next[2000].toInt() == 0)
        check(mix.startClick(clicks, FloatArray(3), 200.0, 4, 3, true, 0.0, 0.0, haptics::add))
        val muted = ShortArray(48000 * 2).also(mix::render)
        check(muted.all { it.toInt() == 0 } && haptics == listOf(0.82f, 0.48f, 0.48f, 0.82f, 0.48f))
        mix.clear()
        mix.render(muted)
        check(!mix.sounding() && haptics.size == 5)
    }
    // Submit 120 ms of score at a time, with the JS side unavailable for 80
    // ms between refills. Check the actual interleaved samples across bursts,
    // including 9.375 ms spacing which lands between output frames at 44.1 kHz.
    for (rate in listOf(32000, 44100, 48000, 96000)) {
        var elapsedNanos = 0L
        val mix = com.freetune.GuitarMix(rate) { elapsedNanos }
        val pcm = wave(rate, 32) { frame, _ -> if (frame == 0) 16000 else 0 }
        val output = ArrayList<Int>()
        var next = 0
        var frame = 0
        for (refill in 0..3) {
            val elapsed = refill * 80.0
            elapsedNanos = refill * 80_000_000L
            val notes = mutableListOf<com.freetune.GuitarScoreNote>()
            while (next < 32 && next * 9.375 <= elapsed + 120) {
                notes += com.freetune.GuitarScoreNote(0, next * 9.375, (next + 1) * 9.375, pcm)
                next++
            }
            mix.schedule(1.0, elapsed, notes)
            val end = ((elapsed + 80) * rate / 1000).toInt()
            while (frame < end) {
                val count = minOf(256, end - frame)
                val buffer = ShortArray(count * 2)
                mix.render(buffer)
                for (i in 0 until count) {
                    check(buffer[2 * i] == buffer[2 * i + 1])
                    if (buffer[2 * i] != 0.toShort()) output.add(frame + i)
                }
                frame += count
            }
        }
        val expected = (0 until 32).map { Math.round(it * 9.375 * rate / 1000).toInt() }
        check(output == expected) { "Missing or misplaced 128th-note attacks at $rate Hz: $output" }
    }
    run {
        val mix = com.freetune.GuitarMix(48000)
        val pcm = wave(frames = 9600)
        fun event(string: Int, at: Double, end: Double) = com.freetune.GuitarScoreNote(string, at, end, pcm)
        fun render(frames: Int) = ShortArray(2 * frames).also { mix.render(it) }
        mix.schedule(1.0, 0.0, listOf(event(0, 0.0, 8.0), event(1, 9.0, 16.0)))
        val sounding = render(192).first()
        check(sounding in 218..221)
        mix.cancel(1.0, doubleArrayOf(0.0))
        mix.schedule(1.0, 4.0, listOf(event(2, 5.0, 20.0)))
        check(render(960).all { it == sounding }) { "Canceled batch revived, muted, or attacked another string" }
        mix.releaseScoreString(1.0, 0, 3.0)
        check(render(4).first() == sounding)
        mix.releaseScoreString(1.0, 0, 0.0)
        render(769)
        check(render(1).all { it == 0.toShort() })
        mix.schedule(2.0, 0.0, listOf(event(0, 0.0, 30.0)))
        render(48)
        val manual = com.freetune.GuitarVoice(mix, pcm)
        manual.playOnString(0)
        mix.cancel(1.0) // A stale cancel must leave session 2 alone.
        render(2400)
        check(render(1).first() == 1000.toShort()) { "Score gate muted a newer live attack" }
        mix.stopScore()
        check(render(1).first() == 1000.toShort()) { "Lifecycle score cleanup muted live input" }
        mix.schedule(2.0, 50.0, listOf(event(1, 51.0, 75.0)))
        check(render(2400).all { it == 1000.toShort() }) { "Stopped native session was revived" }
    }
    run {
        val mix = com.freetune.GuitarMix(48000) { 0L }
        val pcm = wave(frames = 9600)
        fun note(slot: Int, duration: Double) = com.freetune.GuitarScoreNote(slot, 0.0, duration, pcm)
        fun render(frames: Int) = ShortArray(2 * frames).also { mix.render(it) }
        mix.schedule(1.0, 0.0, listOf(note(0, 100.0), note(7, 30.0), note(6, 100.0)))
        check(render(192).first() in 438..442) { "Two guitar tracks did not mix independently" }
        render(2304)
        check(render(1).first() in 218..221) { "A release stopped the other guitar or occupied the click slot" }
    }
    // The right channel starts a new note while the entire previous chord
    // decays on the left. Its arrival must not change the left envelope.
    for (count in listOf(6, 14, 24, 48)) {
        val left = wave(frames = 6000, channels = 2) { _, channel -> if (channel == 0) 1000 else 0 }
        val right = wave(channels = 2) { _, channel -> if (channel == 1) 1000 else 0 }
        val chord = List(count) { com.freetune.GuitarScoreNote(it + 7, 0.0, 100.0, left) }
        fun render(notes: List<com.freetune.GuitarScoreNote>): ShortArray {
            val mix = com.freetune.GuitarMix(48000) { 0L }
            mix.schedule(1.0, 0.0, notes)
            return ShortArray(6000 * 2).also { mix.render(it) }
        }
        val control = render(chord)
        for (delay in listOf(0, 1, 8)) {
            val attack = (100 + delay) * 48
            val mixed = render(chord + com.freetune.GuitarScoreNote(0, 100.0 + delay, 140.0, right))
            check(mixed[2 * attack + 1] > 0 && control[2 * attack] > 0)
            check((mixed.indices step 2).all { mixed[it] == control[it] }) {
                "New attack cut the release of $count voices at +$delay ms"
            }
        }
    }
    // An exhausted PCM cursor is reusable even before render() returns.
    run {
        val left = wave(channels = 2) { _, channel -> if (channel == 0) 1000 else 0 }
        val short = wave(frames = 10)
        val right = wave(channels = 2) { _, channel -> if (channel == 1) 1000 else 0 }
        val notes = List(96) {
            com.freetune.GuitarScoreNote(it + 7, it / 48.0, 100.0, if (it == 8) short else left)
        } + com.freetune.GuitarScoreNote(0, 12.0, 120.0, right)
        fun render(block: Int): ShortArray {
            val mix = com.freetune.GuitarMix(48000) { 0L }
            mix.schedule(1.0, 0.0, notes)
            val output = ShortArray(2048)
            for (offset in output.indices step block * 2) {
                val part = ShortArray(minOf(block * 2, output.size - offset))
                mix.render(part)
                part.copyInto(output, offset)
            }
            return output
        }
        val single = render(1024)
        val frame = 12 * 48
        check(single[frame * 2 + 1] > 0 && single[frame * 2] == single[(frame - 1) * 2])
        check(single.contentEquals(render(240))) { "Render block size changed which strings survived" }
    }
    // The JS rebase can land on either side of the render cursor. Handoff is
    // only valid for the exact attack still in the output, even on one string.
    run {
        val mix = com.freetune.GuitarMix(48000) { 0L }
        val pcm = wave(frames = 32000)
        fun note(at: Double, end: Double) = com.freetune.GuitarScoreNote(0, at, end, pcm)
        fun render(frames: Int) = ShortArray(frames * 2).also { mix.render(it) }
        mix.schedule(1.0, 0.0, listOf(note(0.0, 10.0), note(10.0, 25.0)))
        render(481) // Native has already begun the second attack.
        mix.cancel(1.0, doubleArrayOf(0.0))
        render(770)
        check(render(1).first().toInt() == 0) { "Unexpected successor rang past a tempo change" }
        mix.schedule(2.0, 0.0, listOf(note(0.0, 20.0)))
        render(2)
        mix.cancel(2.0, doubleArrayOf(-1.0)) // JS considers the gate expired.
        render(770)
        check(render(1).first().toInt() == 0) { "Expired score gate survived cancel" }
        mix.schedule(3.0, 0.0, listOf(note(0.0, 100.0)))
        render(2)
        mix.cancel(3.0, doubleArrayOf(0.0))
        com.freetune.GuitarVoice(mix, pcm).playOnString(0)
        mix.releaseScoreString(3.0, 0, 0.0)
        render(770)
        check(render(1).first().toInt() == 1000) { "Transferred gate muted live replacement" }
        mix.schedule(4.0, 0.0, listOf(note(0.0, 100.0)))
        render(770)
        mix.releaseScoreString(3.0, 0, 0.0)
        mix.cancel(3.0)
        check(render(2).all { it.toInt() in 218..221 }) { "Stale rebase muted next score session" }
        mix.cancel(4.0)
        render(770)
        check(render(1).first().toInt() == 0)
    }
    // Scheduling must produce the same attack, dynamics and release samples
    // as fingering the same string at these exact positions.
    run {
        val score = com.freetune.GuitarMix(48000)
        val live = com.freetune.GuitarMix(48000)
        val pcm = wave(rate = 22050, frames = 4096, channels = 2) { f, c -> (7919 * f + 523 * c) % 30001 - 15000 }
        val offsets = listOf(72, 353, 691, 1453)
        fun ms(frame: Int) = frame * 1000.0 / 48000
        val notes = offsets.windowed(2).map { (start, end) ->
            com.freetune.GuitarScoreNote(2, ms(start), ms(end), pcm)
        }
        score.schedule(1.0, 0.0, notes)
        val expected = mutableListOf<Short>()
        var previous = 0
        for ((n, at) in offsets.withIndex()) {
            val block = ShortArray((at - previous) * 2)
            live.render(block)
            expected.addAll(block.asList())
            if (n < notes.size) com.freetune.GuitarVoice(live, pcm).apply {
                setVolume(com.freetune.GUITAR_STRING_VOLUME)
                playOnString(2)
            } else live.stopString(2)
            previous = at
        }
        val tail = ShortArray(1600)
        live.render(tail)
        expected.addAll(tail.asList())
        val actual = ShortArray(expected.size)
        score.render(actual)
        check(actual.asList() == expected) { "Score scheduling changed the mixed waveform or release" }
    }
    // The rendered sample counter freezes when the worker parks. A delayed
    // refill after the rest retains session time and skips expired attacks.
    run {
        var nanos = 0L
        val mix = com.freetune.GuitarMix(48000) { nanos }
        val pcm = wave(frames = 3) { frame, _ -> if (frame == 0) 1000 else 0 }
        fun note(at: Double) = com.freetune.GuitarScoreNote(2, at, at + 5, pcm)
        mix.schedule(1.0, 0.0, listOf(note(0.0)))
        mix.render(ShortArray(960))
        val stamp = android.media.AudioTimestamp().apply {
            framePosition = 240L
            nanoTime = 30_000_000L
        }
        check(mix.presentationDelay(1.0, 480L, stamp) == 25.0)
        check(mix.pendingPresentation == 0.0)
        mix.park()
        nanos = 1_020_000_000L
        mix.schedule(1.0, 990.0, listOf(note(1000.0), note(1023.125)))
        check(mix.pendingPresentation == 1.0) { "Missing timestamp request after same-session rest" }
        val block = ShortArray(960)
        mix.render(block)
        check(block.indices.filter { block[it] != 0.toShort() } == listOf(300, 301)) { "Late batch shifted or replayed a note after a rest" }
        stamp.nanoTime = 1_100_000_000L
        check(mix.presentationDelay(1.0, 480L, stamp) == 75.0)
        check(mix.pendingPresentation == 0.0)
    }
    // A flushed AudioTrack restarts its frame counter, while mix.rendered
    // keeps counting. Account for both origins and the elapsed score time.
    run {
        val mix = com.freetune.GuitarMix(48000) { 1_000_000_000L }
        mix.render(ShortArray(9600))
        mix.park()
        mix.schedule(2.0, 10.0, listOf(com.freetune.GuitarScoreNote(0, 20.0, 100.0, wave())))
        mix.render(ShortArray(1920))
        val timestamp = android.media.AudioTimestamp().apply {
            framePosition = 480L
            nanoTime = 1_085_000_000L
        }
        check(mix.presentationDelay(2.0, 960L, timestamp) == 75.0)
        check(mix.presentationDelay(1.0, 960L, timestamp) == null)
        check(mix.presentationDelay(2.0, 240L, timestamp) == null)
        mix.cancel(2.0)
        check(mix.presentationDelay(2.0, 960L, timestamp) == null)
    }
    // Backpressure can stall a full track without incrementing underrunCount.
    run {
        var nanos = 0L
        val mix = com.freetune.GuitarMix(48000) { nanos }
        fun queue(at: Double) = mix.schedule(1.0, nanos / 1e6, listOf(
            com.freetune.GuitarScoreNote(0, at, at + 250, wave())
        ))
        queue(0.0)
        mix.render(ShortArray(9600))
        val stamp = android.media.AudioTimestamp().apply {
            framePosition = 2400L
            nanoTime = 100_000_000L
        }
        check(mix.presentationDelay(1.0, 4800L, stamp) == 50.0)
        nanos = 100_000_000L
        queue(250.0)
        check(mix.pendingPresentation == 0.0)
        nanos += 350_000_000L
        queue(500.0)
        check(mix.pendingPresentation == 1.0) { "Reported playhead ran past the rendered audio" }
        mix.render(ShortArray(4800))
        stamp.nanoTime = 500_000_000L
        stamp.framePosition = 4800L
        check(mix.presentationDelay(1.0, 7200L, stamp) == 400.0)
        nanos = stamp.nanoTime
        queue(750.0)
        check(mix.pendingPresentation == 0.0)
        mix.cancel(1.0)
        check(mix.pendingPresentation == 0.0)
    }
    // A pause can arrive while a partial write already contains the next
    // downbeat. Drop its remainder before playing the replacement session.
    run {
        val player = com.freetune.GuitarMixer(48000, 240)
        val pcm = wave(frames = 4800)
        player.prepare(pcm)
        val output = android.media.AudioTrack.instances.last()
        val timeout = java.util.concurrent.TimeUnit.SECONDS
        val previous = android.media.AudioTrack.maxWrite
        try {
            android.media.AudioTrack.maxWrite = 120
            player.scheduleScoreNotes(1.0, 0.0, listOf(com.freetune.GuitarScoreNote(2, 0.0, 60.0, pcm)))
            check(output.chunks.poll(2, timeout).all { it > 0 })
            player.pauseScoreNotes(1.0)
            check(output.paused.count == 0L) { "Pause waited for the blocked score write" }
            val resumed = wave(frames = 4800) { _, _ -> -1000 }
            player.scheduleScoreNotes(2.0, 0.0, listOf(com.freetune.GuitarScoreNote(2, 0.0, 60.0, resumed)))
            check(output.flushes.tryAcquire(2, timeout))
            check(output.chunks.poll(2, timeout).all { it < 0 }) { "Old score leaked through pause" }
            player.pauseScoreNotes(1.0)
            output.permits.release()
            check(output.chunks.poll(2, timeout).all { it < 0 }) { "Stale pause cut the new score" }
        } finally {
            android.media.AudioTrack.maxWrite = previous
            player.close()
            check(output.released.await(2, timeout))
        }
    }
    run {
        val mix = com.freetune.GuitarMix(48000)
        val pcm = wave(frames = 4800)
        val manual = com.freetune.GuitarVoice(mix, pcm)
        manual.playOnString(1)
        mix.schedule(1.0, 0.0, listOf(com.freetune.GuitarScoreNote(2, 0.0, 60.0, pcm)))
        mix.render(ShortArray(480))
        check(!mix.pauseScore(1.0)) { "A manual voice shares the output" }
        mix.render(ShortArray(2000))
        check(!manual.finished && !manual.fading)
    }
    run {
        val mix = com.freetune.GuitarMix(48000)
        val pcm = wave(frames = 4800)
        val clicks = Array(3) { wave(frames = 1) { _, _ -> -4000 } }
        check(mix.startClick(clicks, FloatArray(3) { 0.5f }, 100.0, 1, 4, false, 0.0, 10.0, null))
        mix.schedule(1.0, 0.0, listOf(com.freetune.GuitarScoreNote(2, 20.0, 80.0, pcm)))
        check(!mix.pauseScore(1.0))
        val output = ShortArray(2 * 6000)
        mix.render(output)
        check(output.indices.filter { output[it] != 0.toShort() } == listOf(960, 961, 10560, 10561)) {
            "Pausing the score interrupted the click or left a queued note"
        }
    }
    run {
        val mix = com.freetune.GuitarMix(48000)
        val batch = listOf(com.freetune.GuitarScoreNote(2, 0.0, 60.0, wave()))
        check(!mix.pauseScore(1.0))
        mix.schedule(1.0, 0.0, batch)
        val output = ShortArray(480)
        mix.render(output)
        check(output.all { it == 0.toShort() }) { "Late first batch reopened a paused score" }
        mix.schedule(2.0, 0.0, batch)
        mix.render(output)
        check(output.all { it > 0 }) { "Pause blocked a new session" }
    }
    // A rest can outlast the transport's lookahead. Keep the frame clock
    // running between batches, then park when the transport cancels.
    run {
        val player = com.freetune.GuitarMixer(48000, 240)
        val pcm = wave(frames = 3)
        player.prepare(pcm)
        val output = android.media.AudioTrack.instances.last()
        val timeout = java.util.concurrent.TimeUnit.SECONDS
        fun queue(at: Double, elapsed: Double) = player.scheduleScoreNotes(
            1.0, elapsed, listOf(com.freetune.GuitarScoreNote(0, at, at + 250, pcm))
        )
        try {
            queue(0.0, 0.0)
            output.permits.release(100)
            repeat(101) { block ->
                val chunk = output.chunks.poll(2, timeout) ?: error("Output parked during a score rest at block $block")
                check(chunk.any { it != 0.toShort() } == (block == 0))
            }
            queue(4500.0, 500.0)
            output.permits.release(800)
            for (block in 101..900) {
                val chunk = output.chunks.poll(2, timeout) ?: error("Missing score block $block")
                check(chunk.any { it != 0.toShort() } == (block == 900)) { "Attack shifted at block $block" }
            }
            player.cancelScoreNotes(1.0)
            output.permits.release(20)
            check(output.parks.tryAcquire(2, timeout)) { "Output streamed silence after cancellation" }
        } finally {
            player.close()
            check(output.released.await(2, timeout))
        }
    }
    // A stalled output must report the new presentation time before the
    // transport cancels the remaining notes at the old end of the score.
    run {
        val delays = java.util.concurrent.LinkedBlockingQueue<Double>()
        val player = com.freetune.GuitarMixer(48000, 240) { id, delay ->
            check(id == 1.0)
            delays.add(delay)
        }
        player.prepare(wave())
        val output = android.media.AudioTrack.instances.last()
        try {
            val start = System.nanoTime()
            var frame = 240L
            var stall = 0L
            output.timestampSource = {
                it.framePosition = frame
                it.nanoTime = start + frame * 1_000_000_000L / 48000 + 100_000_000L + stall
                true
            }
            player.scheduleScoreNotes(1.0, 0.0, listOf(com.freetune.GuitarScoreNote(0, 900.0, 1000.0, wave())))
            fun nextBlock() {
                check(output.chunks.poll(2, java.util.concurrent.TimeUnit.SECONDS) != null)
            }
            nextBlock()
            output.permits.release(2)
            nextBlock()
            nextBlock()
            val first = delays.poll() ?: error("Missing initial presentation")
            output.underrunCount++
            output.permits.release()
            nextBlock()
            check(delays.isEmpty()) { "Reused a timestamp from before the underrun" }
            stall = 350_000_000L
            frame = 960L
            output.permits.release(2)
            nextBlock()
            nextBlock()
            val revised = delays.poll() ?: error("Score delay not refreshed after underrun")
            check(kotlin.math.abs(revised - first - 350.0) < 0.001)
            check(delays.isEmpty())
        } finally {
            player.close()
            check(output.released.await(2, java.util.concurrent.TimeUnit.SECONDS))
        }
    }
    // Retain all twelve lookahead notes without reserving twelve hardware slots.
    val mixer = com.freetune.GuitarMixer(48000, 256)
    val voices = (0 until 12).map { mixer.prepare(wave()) }
    check(android.media.AudioTrack.live.get() == 1)
    val track = android.media.AudioTrack.instances.last()
    check(track.chunks.isEmpty()) { "Idle preparation must not keep streaming silence" }
    track.restoredBufferSize = track.bufferCapacityInFrames
    voices[0].play()
    val first = track.chunks.poll(2, java.util.concurrent.TimeUnit.SECONDS) ?: error("No guitar output")
    if (track.bufferSizeInFrames != 512) {
        mixer.close()
        check(track.released.await(2, java.util.concurrent.TimeUnit.SECONDS))
        error("Automatic route recovery enlarged the low-latency buffer to ${track.bufferSizeInFrames} frames")
    }
    check(first.all { it == 1000.toShort() })
    track.setBufferSizeInFrames(track.bufferCapacityInFrames)
    track.permits.release()
    check(track.chunks.poll(2, java.util.concurrent.TimeUnit.SECONDS) != null)
    if (track.bufferSizeInFrames != 512) {
        mixer.close()
        check(track.released.await(2, java.util.concurrent.TimeUnit.SECONDS))
        error("A route change during write enlarged the audio buffer")
    }
    mixer.close() // also unblocks a pending write
    check(track.released.await(2, java.util.concurrent.TimeUnit.SECONDS))
    check(android.media.AudioTrack.live.get() == 0)

    run {
        val mix = com.freetune.GuitarMix(48000)
        val notes = (0 until 6).map { com.freetune.GuitarVoice(mix, wave()).also { it.play() } }
        val block = ShortArray(2)
        mix.render(block)
        check(block.toList() == listOf<Short>(6000, 6000))
        notes[0].release()
        mix.render(block)
        check(block.toList() == listOf<Short>(5000, 5000)) { "Stopping one string stopped another" }
        mix.clear()
        com.freetune.GuitarVoice(mix, wave(channels = 2) { _, channel -> if (channel == 0) 12000 else -8000 }).play()
        mix.render(block)
        check(block.toList() == listOf<Short>(12000, -8000)) { "Stereo preview collapsed or swapped channels" }
    }
    for (rate in listOf(32000, 44100, 48000, 96000)) {
        val mix = com.freetune.GuitarMix(rate)
        com.freetune.GuitarVoice(mix, wave(22050, 2205) { frame, _ -> (10000 * kotlin.math.sin(2 * Math.PI * 440 * frame / 22050)).toInt() }).play()
        val output = ShortArray((rate / 10 + 10) * 2)
        mix.render(output)
        val crossings = (2 until rate / 10 * 2 step 2).count { output[it - 2] <= 0 && output[it] > 0 }
        check(crossings == 44) { "Wrong pitch at output rate $rate: $crossings cycles" }
        check(output.takeLast(16).all { it == 0.toShort() }) { "Wrong duration at output rate $rate" }
    }
    run {
        val mix = com.freetune.GuitarMix(48000)
        val note = com.freetune.GuitarVoice(mix, wave())
        note.play(); note.fade()
        val output = ShortArray((768 + 10) * 2)
        mix.render(output)
        check(output[0] == 1000.toShort() && output[1536] == 0.toShort())
        check((2 until output.size step 2).all { output[it] <= output[it - 2] }) { "Release tail jumped upwards" }
        repeat(20) { index ->
            val voice = com.freetune.GuitarVoice(mix, wave(frames = 8) { frame, _ -> if (frame == 0) 1000 + index else 0 })
            voice.play()
            val attack = ShortArray(2)
            mix.render(attack)
            check(attack[0].toInt() == 1000 + index) { "Rapid attack $index was lost" }
            voice.fade()
        }
        mix.clear()
        repeat(6) { com.freetune.GuitarVoice(mix, wave { _, _ -> 30000 }).play() }
        val loud = ShortArray(2)
        mix.render(loud)
        check(loud[0] == Short.MAX_VALUE) { "Mix overflow wrapped the signal" }
        mix.clear()
        // Two overlapping brushes must retain peak order and stereo balance.
        val peaks = intArrayOf(12000, 17000, 18500, -17000, -18500)
        for (slot in 7..8) {
            val brush = wave(frames = peaks.size, channels = 2) { frame, channel ->
                peaks[frame] / (channel + 1)
            }
            com.freetune.GuitarVoice(mix, brush).playOnString(slot)
        }
        val overlap = ShortArray(peaks.size * 2)
        mix.render(overlap)
        check(overlap[0].toInt() == 24000 && overlap[1].toInt() == 12000)
        check(overlap[2] < overlap[4] && overlap[4] < Short.MAX_VALUE) { "Overlapping peaks clipped: ${overlap.toList()}" }
        check(overlap[6].toInt() == -overlap[2] && overlap[8].toInt() == -overlap[4])
        check(peaks.indices.all { kotlin.math.abs(overlap[2 * it] - 2 * overlap[2 * it + 1]) <= 1 })
        mix.clear()
        com.freetune.GuitarVoice(mix, wave(frames = 1)).play()
        com.freetune.GuitarVoice(mix, wave(frames = 2) { _, _ -> 31000 }).play()
        val tail = ShortArray(4)
        mix.render(tail)
        check(tail[2].toInt() == 31000) { "Solo tail changed after the other voice ended: ${tail[2]}" }
        mix.clear()
        repeat(100) {
            com.freetune.GuitarVoice(mix, wave { _, _ -> 100 }).also { it.play(); it.fade() }
        }
        mix.render(loud)
        check(loud[0].toInt() == 1400) { "Release tails grew without a bound" }
    }
    // Recover a lost audio route, preserving partial write offsets and one output.
    android.media.AudioTrack.created.clear()
    android.media.AudioTrack.failNext = android.media.AudioTrack.ERROR_DEAD_OBJECT
    android.media.AudioTrack.maxWrite = 2
    val recovering = com.freetune.GuitarMixer(48000, 256)
    val voice = recovering.prepare(wave(frames = 8, channels = 2) { frame, channel -> frame * 100 + channel })
    val old = android.media.AudioTrack.created.poll() ?: error("No initial output")
    voice.play()
    val replacement = android.media.AudioTrack.created.poll(2, java.util.concurrent.TimeUnit.SECONDS) ?: error("Dead output was not recreated")
    check(old.released.count == 0L && android.media.AudioTrack.live.get() == 1)
    repeat(8) { frame ->
        val chunk = replacement.chunks.poll(2, java.util.concurrent.TimeUnit.SECONDS) ?: error("Missing partial write")
        check(chunk.toList() == listOf((frame * 100).toShort(), (frame * 100 + 1).toShort()))
        replacement.permits.release()
    }
    android.media.AudioTrack.maxWrite = Int.MAX_VALUE
    replacement.underrunCount++
    replacement.permits.release(100)
    check(replacement.paused.await(2, java.util.concurrent.TimeUnit.SECONDS)) { "Output did not park after the tail" }
    check(replacement.bufferSizeInFrames > 512) { "Output did not adapt to underruns" }
    val adaptedFrames = replacement.bufferSizeInFrames
    replacement.chunks.clear()
    replacement.permits.drainPermits()
    replacement.restoredBufferSize = replacement.bufferCapacityInFrames
    recovering.prepare(wave()).play()
    check(replacement.chunks.poll(2, java.util.concurrent.TimeUnit.SECONDS) != null)
    if (replacement.bufferSizeInFrames != adaptedFrames) {
        recovering.close()
        check(replacement.released.await(2, java.util.concurrent.TimeUnit.SECONDS))
        error("Route recovery lost the buffer adjustment for underruns")
    }
    recovering.close()
    check(replacement.released.await(2, java.util.concurrent.TimeUnit.SECONDS))
    check(android.media.AudioTrack.maximumLive.get() == 1 && android.media.AudioTrack.live.get() == 0)
    // Simulate six transient device underruns, then stable playing separated
    // by rests. Shrinking must happen between phrases, without cutting a note.
    val adaptive = com.freetune.GuitarMixer(48000, 256)
    try {
        val attack = adaptive.prepare(wave(frames = 4096))
        val output = android.media.AudioTrack.instances.last()
        val timeout = java.util.concurrent.TimeUnit.SECONDS
        fun park() {
            output.permits.release(1024)
            check(output.parks.tryAcquire(2, timeout)) { "Output did not park" }
            // The park signal fires inside the mix lock. Acquire it after the
            // worker has finished flushing and adjusting the hardware buffer.
            adaptive.prepare(wave(frames = 1))
            output.permits.drainPermits()
            output.chunks.clear()
        }
        attack.play()
        repeat(6) {
            check(output.chunks.poll(2, timeout) != null)
            output.underrunCount++
            output.permits.release()
        }
        park()
        check(output.bufferSizeInFrames == 2048)
        val phrase = adaptive.prepare(wave(frames = 48000 * 4))
        for (expected in 1792 downTo 512 step 256) {
            phrase.play()
            check(output.chunks.poll(2, timeout) != null)
            output.permits.release(600) // 3.2 s of audible stereo audio
            repeat(600) { check(output.chunks.poll(2, timeout) != null) }
            check(output.bufferSizeInFrames == expected + 256) { "Buffer shrank mid-note" }
            park()
            check(output.bufferSizeInFrames == expected) { "Stable playing retained transient buffer growth" }
        }
        phrase.play()
        check(output.chunks.poll(2, timeout) != null)
        output.underrunCount++
        park()
        check(output.bufferSizeInFrames == 768) { "A failed reduction retried too soon" }
        phrase.play()
        park()
        check(output.bufferSizeInFrames == 512) { "The conservative retry did not recover" }
    } finally {
        adaptive.close()
        check(android.media.AudioTrack.instances.last().released.await(2, java.util.concurrent.TimeUnit.SECONDS))
    }
    // Split long periods while covering a full read and respecting the device floor.
    android.media.AudioTrack.minimumFrames = 1792
    val floorMixer = com.freetune.GuitarMixer(48000, 1088)
    try {
        val phrase = floorMixer.prepare(wave(frames = 48000 * 4))
        val output = android.media.AudioTrack.instances.last()
        phrase.play()
        output.permits.release(1024)
        check(output.parks.tryAcquire(2, java.util.concurrent.TimeUnit.SECONDS))
        floorMixer.prepare(wave(frames = 1))
        check(output.bufferSizeInFrames == 1792)
        check(output.requestedBufferSizes.first() in 1089..(1088 + 48000 * 6 / 1000))
        check(output.requestedBufferSizes.count { it < 1792 } == 1) { "Repeated an unsupported buffer size" }
    } finally {
        floorMixer.close()
        check(android.media.AudioTrack.instances.last().released.await(2, java.util.concurrent.TimeUnit.SECONDS))
        android.media.AudioTrack.minimumFrames = 1
    }
    println("Guitar mixer passed: 32 sample-timed 128th-note attacks across 80 ms bridge gaps at four output rates, cancellation, voice ownership, idle re-anchoring; one hardware output for twelve notes, six-string mix, stereo, four output rates, 20 rapid attacks, fades, clipping, idle/close, partial writes, lost output and adaptive buffering.")
}
