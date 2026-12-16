package com.freetune

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtException
import ai.onnxruntime.OrtLoggingLevel
import ai.onnxruntime.OrtProvider
import ai.onnxruntime.OrtSession
import ai.onnxruntime.providers.NNAPIFlags
import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.PowerManager
import android.os.SharedMemory
import androidx.annotation.Keep
import java.io.Closeable
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.channels.FileChannel
import java.util.concurrent.CountDownLatch

/** One session per import. NumPy and ORT share the same mapped tensors. */
@Keep
class AndroidStems(context: Context, private val folder: File, private val checkJob: () -> Unit,
                   private val onProgress: (Double) -> Unit) : Closeable {
    private val env = OrtEnvironment.getEnvironment()
    private val tensors = mutableListOf<OnnxTensor>()
    private val shared = mutableMapOf<String, ByteBuffer>()
    private var network: OrtSession? = null
    private val assets = context.assets
    // Opt in only in an isolated debug install. Never change the beat network.
    private val probeNnapi = BuildConfig.DEBUG && File(context.filesDir, "htdemucs-nnapi").isFile
    private var nnapiRequested = false
    private val memory = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    private val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    private val decoded = CountDownLatch(1)
    @Volatile private var failed = false

    fun finishDecode(success: Boolean) {
        failed = !success
        decoded.countDown()
    }

    fun decoding(): Boolean {
        checkJob()
        return decoded.count != 0L
    }

    fun awaitDecoded() {
        decoded.await()
        checkJob()
        check(!failed)
    }

    private external fun capacity(mode: Int, cores: Int, spareMiB: Int, pressure: Int): Int

    // Report only available resources to the shared policy in core.rs.
    private fun budget(mode: Int): Int {
        val info = ActivityManager.MemoryInfo().also(memory::getMemoryInfo)
        val spare = if (info.lowMemory || memory.isLowRamDevice) 0 else
            ((info.availMem - info.threshold).coerceAtLeast(0L) / (1024 * 1024)).toInt()
        val pressure = when {
            power.isPowerSaveMode -> 2
            Build.VERSION.SDK_INT < 29 -> 1
            else -> when (power.currentThermalStatus) {
                PowerManager.THERMAL_STATUS_NONE -> 0
                PowerManager.THERMAL_STATUS_LIGHT, PowerManager.THERMAL_STATUS_MODERATE -> 1
                else -> 2
            }
        }
        return capacity(mode, Runtime.getRuntime().availableProcessors(), spare, pressure)
    }

    fun canOverlapDecode(): Boolean = budget(1) != 0

    fun cleanupWorkers(): Int = budget(2)

    init { System.loadLibrary("freetune_song_fingerprint") }

    private external fun address(buffer: ByteBuffer): Long

    // Older debug libraries have capacity() but no direct-buffer JNI bridge.
    // Choose the file-backed path before allocating any shared tensors.
    private val supportsSharedBuffers by lazy {
        try { address(ByteBuffer.allocateDirect(1)) != 0L }
        catch (_: UnsatisfiedLinkError) { false }
    }

    fun bufferAddress(name: String, bytes: Int): Long {
        val buffer = shared[name] ?: return 0
        require(buffer.capacity() == bytes)
        return address(buffer).also { check(it != 0L) }
    }

    // The mapped buffer stays valid after closing the descriptor. Keep it
    // alive until all Python workers have joined and ORT releases its tensors.
    private fun mappedBuffer(name: String, bytes: Long): ByteBuffer {
        if (Build.VERSION.SDK_INT >= 27 && android.os.Process.is64Bit() &&
            bytes >= 1024 * 1024 && budget(1) != 0 && supportsSharedBuffers) {
            try {
                val buffer = SharedMemory.create(name, bytes.toInt()).use { it.mapReadWrite() }
                shared[name] = buffer
                return buffer
            } catch (_: android.system.ErrnoException) {
                // Fall back to the cache file on devices without enough shared memory.
            }
        }
        return RandomAccessFile(File(folder, name), "rw").use { file ->
            file.setLength(bytes)
            file.channel.map(FileChannel.MapMode.READ_WRITE, 0, bytes)
        }
    }

    private fun tensor(name: String, vararg shape: Long): OnnxTensor {
        val buffer = mappedBuffer(name, shape.fold(4L) { a, b -> a * b })
        return OnnxTensor.createTensor(env, buffer.order(ByteOrder.nativeOrder()).asFloatBuffer(), shape)
            .also { tensors.add(it) }
    }

    fun start() {
        val path = File(folder, "six.onnx")
        assets.open("htdemucs.onnx").use { input ->
            path.outputStream().use { input.copyTo(it) }
        }
        val start = android.os.SystemClock.elapsedRealtime()
        nnapiRequested = probeNnapi && Build.VERSION.SDK_INT >= 29 &&
            OrtProvider.NNAPI in OrtEnvironment.getAvailableProviders()
        network = try {
            separatorSession(path, nnapiRequested)
        } catch (error: OrtException) {
            if (!nnapiRequested) throw error
            android.util.Log.w("FreeTuneStems", "NNAPI setup failed, using CPU: ${error.code}")
            nnapiRequested = false
            separatorSession(path, false)
        }
        if (BuildConfig.DEBUG) {
            val elapsed = android.os.SystemClock.elapsedRealtime() - start
            progress("HTDemucs session_ms=$elapsed nnapi_probe=$probeNnapi nnapi_requested=$nnapiRequested")
        }
        tensor("input", 1, 2, 343980)
        tensor("wave", 1, 6, 2, 343980)
        tensor("spectrum", 12, 2, 2049, 340)
        if (BuildConfig.DEBUG) android.util.Log.i("FreeTuneStems", "HTDemucs RAM buffers=${shared.size}/3")
    }

    private fun separatorSession(path: File, nnapi: Boolean): OrtSession =
        OrtSession.SessionOptions().use {
            // Parallelize the large separator kernels within one session.
            // The smaller rhythm network shares CPU time with guitar cleanup.
            val threads = budget(0)
            it.setIntraOpNumThreads(threads)
            it.setInterOpNumThreads(1)
            val reuse = android.os.Process.is64Bit() && budget(3) != 0
            it.setCPUArenaAllocator(reuse)
            // Without a retained arena, use the fixed window's allocation
            // pattern to avoid allocating every intermediate independently.
            it.setMemoryPatternOptimization(!reuse)
            // Keep workers ready between short kernels only during inference.
            val spin = threads >= 4 && budget(4) != 0
            if (BuildConfig.DEBUG) android.util.Log.i("FreeTuneStems", "HTDemucs arena=$reuse spin=$spin")
            it.addConfigEntry("session.intra_op.allow_spinning", if (spin) "1" else "0")
            if (spin) it.addConfigEntry("session.force_spinning_stop", "1")
            if (nnapi) {
                // The model uses symbolic extents for CPU buffer reuse only.
                // NNAPI needs static shapes. Never enable relaxed FP16 math.
                it.setSymbolicDimensionValue("dim1", 2L)
                it.setSymbolicDimensionValue("dim2", 343980L)
                it.setSessionLogLevel(OrtLoggingLevel.ORT_LOGGING_LEVEL_INFO)
                it.addNnapi(java.util.EnumSet.of(NNAPIFlags.CPU_DISABLED))
            }
            env.createSession(path.absolutePath, it)
        }

    fun progress(stage: String) {
        checkJob()
        if (BuildConfig.DEBUG) android.util.Log.i("FreeTuneStems", stage)
    }

    fun completed(done: Double, total: Int) {
        checkJob()
        require(total > 0 && done in 0.0..total.toDouble())
        onProgress((1.0 + done) / (1.0 + total))
    }

    fun predict() {
        predictSlot(0)
    }

    fun parallelWindows(): Int = if (!nnapiRequested && android.os.Process.is64Bit()) budget(6) else 1

    fun canContinueParallel(): Boolean = budget(7) != 0

    fun reserveSlot(): Boolean {
        // The Python scheduler allocates all slots before any worker starts.
        val count = tensors.size
        val slot = count / 3
        if (slot !in 1..2 || folder.usableSpace < 512L * 1024 * 1024 || budget(5) == 0) return false
        return try {
            tensor("input$slot", 1, 2, 343980)
            tensor("wave$slot", 1, 6, 2, 343980)
            tensor("spectrum$slot", 12, 2, 2049, 340)
            true
        } catch (e: java.io.IOException) {
            while (tensors.size > count) tensors.removeAt(tensors.lastIndex).close()
            for (name in listOf("input", "wave", "spectrum")) shared.remove("$name$slot")
            false
        }
    }

    fun predictSlot(slot: Int) {
        checkJob()
        require(slot in 0 until tensors.size / 3)
        val first = slot * 3
        fun runWindow() {
            val session = checkNotNull(network)
            val outputs = session.outputNames.toList()
            session.run(mapOf("mix" to tensors[first]),
                mapOf(outputs[0] to tensors[first + 1], outputs[1] to tensors[first + 2])).close()
        }
        try {
            runWindow()
        } catch (error: OrtException) {
            if (!nnapiRequested) throw error
            // The probe has one inference worker. Recompute the entire failed
            // window before exposing either output to overlap-add.
            checkJob()
            android.util.Log.w("FreeTuneStems", "NNAPI run failed, retrying window on CPU: ${error.code}")
            nnapiRequested = false
            network?.close()
            network = null
            network = separatorSession(File(folder, "six.onnx"), false)
            runWindow()
        }
        checkJob()
    }

    fun startBeats() {
        checkJob()
        check(network == null && tensors.isEmpty())
        val bytes = assets.open("beat.onnx").use { it.readBytes() }
        network = OrtSession.SessionOptions().use {
            it.setIntraOpNumThreads(Runtime.getRuntime().availableProcessors().coerceIn(1, 3))
            it.setInterOpNumThreads(1)
            it.addConfigEntry("session.intra_op.allow_spinning", "0")
            env.createSession(bytes, it)
        }
        tensor("mel", 1, 1500, 128)
        tensor("beats", 1, 1500)
        tensor("downbeats", 1, 1500)
    }

    fun predictBeats() {
        checkJob()
        checkNotNull(network).run(mapOf("spect" to tensors[0]),
            mapOf("beat" to tensors[1], "downbeat" to tensors[2])).close()
    }

    override fun close() {
        tensors.forEach { it.close() }
        tensors.clear()
        if (Build.VERSION.SDK_INT >= 27) shared.values.forEach { SharedMemory.unmap(it) }
        shared.clear()
        network?.close()
        network = null
    }
}
