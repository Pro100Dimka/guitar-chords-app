package android.media
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger
class AudioFormat {
    companion object { const val CHANNEL_IN_MONO = 1; const val CHANNEL_OUT_STEREO = 12; const val ENCODING_PCM_16BIT = 2 }
    class Builder {
        fun setSampleRate(rate: Int) = this
        fun setEncoding(encoding: Int) = this
        fun setChannelMask(mask: Int) = this
        fun build() = AudioFormat()
    }
}
class AudioAttributes {
    companion object { const val USAGE_GAME = 14; const val CONTENT_TYPE_MUSIC = 2 }
    class Builder {
        fun setUsage(value: Int) = this
        fun setContentType(value: Int) = this
        fun build() = AudioAttributes()
    }
}
class AudioTimestamp {
    var framePosition = 0L
    var nanoTime = 0L
}

class AudioTrack {
    var timestampSource: ((AudioTimestamp) -> Boolean)? = null
    fun getTimestamp(timestamp: AudioTimestamp) = timestampSource?.invoke(timestamp) ?: false
    companion object {
        const val MODE_STREAM = 1
        const val PERFORMANCE_MODE_LOW_LATENCY = 1
        const val WRITE_BLOCKING = 0
        const val ERROR_DEAD_OBJECT = -6
        val instances = java.util.concurrent.CopyOnWriteArrayList<AudioTrack>()
        val created = java.util.concurrent.LinkedBlockingQueue<AudioTrack>()
        val live = AtomicInteger()
        val maximumLive = AtomicInteger()
        var failNext = 0
        var maxWrite = Int.MAX_VALUE
        var minimumFrames = 1
        fun getMinBufferSize(rate: Int, channels: Int, encoding: Int) = 4096
    }
    class Builder {
        fun setAudioAttributes(value: AudioAttributes) = this
        fun setAudioFormat(value: AudioFormat) = this
        fun setTransferMode(value: Int) = this
        fun setBufferSizeInBytes(value: Int) = this
        fun setPerformanceMode(value: Int) = this
        fun build() = AudioTrack()
    }
    val chunks = java.util.concurrent.LinkedBlockingQueue<ShortArray>()
    val permits = java.util.concurrent.Semaphore(0)
    val released = CountDownLatch(1)
    val paused = CountDownLatch(1)
    val parks = java.util.concurrent.Semaphore(0)
    var restoredBufferSize: Int? = null
    @Volatile var underrunCount = 0
    val requestedBufferSizes = mutableListOf<Int>()
    var bufferSizeInFrames = 512
        private set
    val bufferCapacityInFrames = 2048
    init {
        maximumLive.accumulateAndGet(live.incrementAndGet(), ::maxOf)
        instances.add(this)
        created.add(this)
    }
    fun setBufferSizeInFrames(frames: Int): Int {
        requestedBufferSizes.add(frames)
        bufferSizeInFrames = frames.coerceIn(minimumFrames, bufferCapacityInFrames)
        return bufferSizeInFrames
    }
    fun play() {
        check(released.count == 1L)
        restoredBufferSize?.let { bufferSizeInFrames = it; restoredBufferSize = null }
    }
    fun write(data: ShortArray, offset: Int, count: Int, mode: Int): Int {
        if (failNext != 0) { val result = failNext; failNext = 0; return result }
        val size = minOf(count, maxWrite)
        chunks.add(data.copyOfRange(offset, offset + size))
        permits.acquire()
        return size
    }
    fun pause() { permits.release(); paused.countDown(); parks.release() }
    val flushes = java.util.concurrent.Semaphore(0)
    fun flush() { flushes.release() }
    fun release() {
        check(released.count == 1L) { "Hardware track released twice" }
        live.decrementAndGet()
        released.countDown()
    }
}
object MediaRecorder { object AudioSource { const val MIC = 1 } }
class AudioRecord(source: Int, rate: Int, channel: Int, encoding: Int, size: Int) {
    private val stopped = CountDownLatch(1)
    private var frames = 0
    companion object {
        val readers = AtomicInteger()
        val released = AtomicInteger()
        var frequency = 0.0
        var permissionGranted = true
        var stoppedRead = -1
        var failedRead: Int? = null
        var throwRead = false
        var successfulReads = 2
        var blocked = CountDownLatch(1)
        const val STATE_INITIALIZED = 1
        const val RECORDSTATE_RECORDING = 3
        const val READ_BLOCKING = 0
        var minimumBytes = 2940
        var allocatedBytes = 0
        var requestedShorts = 0
        fun getMinBufferSize(rate: Int, channel: Int, encoding: Int) = minimumBytes
    }
    class Builder {
        fun setAudioSource(source: Int) = this
        fun setAudioFormat(format: AudioFormat) = this
        fun setBufferSizeInBytes(size: Int) = this
        fun build() = AudioRecord(1, 44100, 1, 2, 4096)
    }
    val state = STATE_INITIALIZED
    var recordingState = 0
    init {
        if (!permissionGranted) throw SecurityException("Microphone denied")
        allocatedBytes = size
    }
    fun startRecording() { recordingState = RECORDSTATE_RECORDING }
    fun read(buffer: ShortArray, offset: Int, size: Int, mode: Int) = read(buffer, offset, size)
    fun read(buffer: ShortArray, offset: Int, size: Int): Int {
        requestedShorts = size
        check(readers.incrementAndGet() == 1) { "Overlapping capture threads" }
        try {
            if (frames++ < successfulReads) {
                for (i in 0 until size) buffer[i] = (kotlin.math.sin(2 * Math.PI * frequency * i / 44100) * 16384).toInt().toShort()
                return size
            }
            blocked.countDown()
            if (throwRead) throw IllegalStateException("Audio device lost")
            failedRead?.let { return it }
            stopped.await()
            return stoppedRead
        } finally { readers.decrementAndGet() }
    }
    fun stop() { recordingState = 0; stopped.countDown() }
    fun release() { check(readers.get() == 0); released.incrementAndGet() }
}
