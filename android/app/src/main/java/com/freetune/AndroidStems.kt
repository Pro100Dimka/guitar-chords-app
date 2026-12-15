package com.freetune

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.PowerManager
import androidx.annotation.Keep
import java.io.Closeable
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteOrder
import java.nio.channels.FileChannel
import java.util.concurrent.CountDownLatch

/** One session per import. NumPy and ORT share the same mapped tensors. */
@Keep
class AndroidStems(context: Context, private val folder: File, private val checkJob: () -> Unit,
                   private val onProgress: (Double) -> Unit) : Closeable {
    private val env = OrtEnvironment.getEnvironment()
    private val tensors = mutableListOf<OnnxTensor>()
    private var network: OrtSession? = null
    private val assets = context.assets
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

    fun canOverlapDecode(): Boolean {
        if (Runtime.getRuntime().availableProcessors() < 4 || memory.isLowRamDevice) return false
        val info = ActivityManager.MemoryInfo().also(memory::getMemoryInfo)
        return !info.lowMemory && info.availMem > info.threshold + 2304L * 1024 * 1024
    }

    fun cleanupWorkers(): Int {
        val cores = Runtime.getRuntime().availableProcessors()
        if (cores < 4 || memory.isLowRamDevice) return 1
        val info = ActivityManager.MemoryInfo().also(memory::getMemoryInfo)
        val spare = info.availMem - info.threshold
        return when {
            info.lowMemory || spare < 1024L * 1024 * 1024 -> 1
            cores >= 6 && spare >= 1536L * 1024 * 1024 -> 3
            else -> 2
        }
    }

    init { System.loadLibrary("freetune_song_fingerprint") }

    private fun tensor(name: String, vararg shape: Long): OnnxTensor {
        val bytes = shape.fold(4L) { a, b -> a * b }
        val buffer = RandomAccessFile(File(folder, name), "rw").use { file ->
            file.setLength(bytes)
            file.channel.map(FileChannel.MapMode.READ_WRITE, 0, bytes)
        }
        return OnnxTensor.createTensor(env, buffer.order(ByteOrder.nativeOrder()).asFloatBuffer(), shape)
            .also { tensors.add(it) }
    }

    fun start() {
        val path = File(folder, "six.onnx")
        assets.open("htdemucs.onnx").use { input ->
            path.outputStream().use { input.copyTo(it) }
        }
        network = OrtSession.SessionOptions().use {
            // Parallelize the large separator kernels within one session.
            // The smaller rhythm network shares CPU time with guitar cleanup.
            val threads = Runtime.getRuntime().availableProcessors().coerceIn(1, 6)
            it.setIntraOpNumThreads(threads)
            it.setInterOpNumThreads(1)
            // HTDemucs retains ~2 GiB until close(). Leave another GiB for
            // decoding, mapped outputs and overlap processing above the OS reserve.
            val info = ActivityManager.MemoryInfo().also(memory::getMemoryInfo)
            val reuse = android.os.Process.is64Bit() && !memory.isLowRamDevice &&
                !info.lowMemory && info.availMem - info.threshold >= 3072L * 1024 * 1024
            it.setCPUArenaAllocator(reuse)
            // A second, contiguous memory pattern nearly doubles the peak.
            it.setMemoryPatternOptimization(false)
            // Keep workers ready between short kernels only during inference.
            val spin = threads >= 4 && !power.isPowerSaveMode &&
                Build.VERSION.SDK_INT >= 29 && power.currentThermalStatus < PowerManager.THERMAL_STATUS_MODERATE
            if (BuildConfig.DEBUG) android.util.Log.i("FreeTuneStems", "HTDemucs arena=$reuse spin=$spin")
            it.addConfigEntry("session.intra_op.allow_spinning", if (spin) "1" else "0")
            if (spin) it.addConfigEntry("session.force_spinning_stop", "1")
            env.createSession(path.absolutePath, it)
        }
        tensor("input", 1, 2, 343980)
        tensor("wave", 1, 6, 2, 343980)
        tensor("spectrum", 12, 2, 2049, 340)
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

    fun enablePipeline(): Boolean {
        // A second mapped output pair is ~80 MiB. Never start a second
        // inference session, or reserve this space on constrained devices.
        if (Runtime.getRuntime().availableProcessors() < 4 || memory.isLowRamDevice ||
            folder.usableSpace < 512L * 1024 * 1024) return false
        val info = ActivityManager.MemoryInfo().also(memory::getMemoryInfo)
        if (info.lowMemory || info.availMem < info.threshold + 1024L * 1024 * 1024) return false
        val count = tensors.size
        return try {
            tensor("wave1", 1, 6, 2, 343980)
            tensor("spectrum1", 12, 2, 2049, 340)
            true
        } catch (e: java.io.IOException) {
            while (tensors.size > count) tensors.removeAt(tensors.lastIndex).close()
            false
        }
    }

    fun predictSlot(slot: Int) {
        checkJob()
        require(slot in 0..1)
        val session = checkNotNull(network)
        val outputs = session.outputNames.toList()
        val first = 1 + slot * 2
        session.run(mapOf("mix" to tensors[0]),
            mapOf(outputs[0] to tensors[first], outputs[1] to tensors[first + 1])).close()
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
        network?.close()
        network = null
    }
}
