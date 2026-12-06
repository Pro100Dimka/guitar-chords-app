/** Platform boundaries for extracted production instrument/lifecycle methods.
 * AudioTrack output, fade completion and worker dispatch are deterministic doubles;
 * no Android device audio or latency is measured here.
 */
enum class LifecycleState { BEFORE_CREATE, BEFORE_RESUME, RESUMED }

class InstrumentContext(var lifecycleState: LifecycleState = LifecycleState.RESUMED) {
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
    fun play() { check(!released); playing = true; plays++ }
    fun pause() { check(!released); playing = false }
    fun release() { check(!released) { "AudioTrack released twice" }; released = true; playing = false }
}

class InstrumentWorker {
    private val pending = ArrayDeque<() -> Unit>()
    var closed = false
    var submitted = 0
    fun execute(work: () -> Unit) {
        if (closed || pending.size >= 32) throw java.util.concurrent.RejectedExecutionException()
        submitted++
        pending.addLast(work)
    }
    fun shutdown() { closed = true }
    fun drain() { while (pending.isNotEmpty()) pending.removeFirst().invoke() }
}

class InstrumentAudioManager {
    var abandoned = 0
    fun abandonAudioFocus(listener: Any) { abandoned++ }
}
class InstrumentMixer { fun close() {} }

open class InstrumentModule(val context: InstrumentContext) {
    var recorder: Any? = null
    var player: InstrumentTrack? = null
    var cue: InstrumentTrack? = null
    var guitar: InstrumentTrack? = null
    var metronome: InstrumentTrack? = null
    var drumGroove: InstrumentTrack? = null
    var recordedMetronomeBeat: InstrumentTrack? = null
    val recordedMetronomeBeats = mutableMapOf<String, InstrumentTrack>()
    val metronomeBeats = mutableMapOf<Int, InstrumentTrack>()
    val guitarStrings = mutableMapOf<Int, InstrumentTrack>()
    val instrumentSampleRate = 48000
    val guitarMixer = InstrumentMixer()
    val guitarPcm = linkedMapOf<String, ByteArray>()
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
    fun guitarImpact(index: Int, intensity: Float) {}
    fun finishTake() { recorder = null }
    fun pcmTrack(bytes: ByteArray, rate: Int, channels: Int): InstrumentTrack =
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
    open fun invalidate() {}
}

fun main() {
    checkGuitarMixer()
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
    for (invalid in listOf(ByteArray(44), wave().copyOf(47), wave(rate = 0))) {
        check(runCatching { com.freetune.GuitarVoice(com.freetune.GuitarMix(48000), invalid) }.isFailure)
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
    // The requested two bursts may be below the hardware's supported floor.
    android.media.AudioTrack.minimumFrames = 896
    val floorMixer = com.freetune.GuitarMixer(48000, 256)
    try {
        val phrase = floorMixer.prepare(wave(frames = 48000 * 4))
        val output = android.media.AudioTrack.instances.last()
        phrase.play()
        output.permits.release(1024)
        check(output.parks.tryAcquire(2, java.util.concurrent.TimeUnit.SECONDS))
        floorMixer.prepare(wave(frames = 1))
        check(output.bufferSizeInFrames == 896)
        check(output.requestedBufferSizes.count { it < 896 } == 1) { "Repeated an unsupported buffer size" }
    } finally {
        floorMixer.close()
        check(android.media.AudioTrack.instances.last().released.await(2, java.util.concurrent.TimeUnit.SECONDS))
        android.media.AudioTrack.minimumFrames = 1
    }
    println("Guitar mixer passed: one hardware output for twelve notes, six-string mix, stereo, four output rates, 20 rapid attacks, fades, clipping, idle/close, partial writes, lost output and adaptive buffering.")
}
