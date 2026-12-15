package com.freetune

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import androidx.annotation.Keep
import java.io.Closeable
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteOrder
import java.nio.channels.FileChannel

/** One session per import. NumPy and ORT share the same mapped tensors. */
@Keep
class AndroidStems(context: Context, private val folder: File, private val checkJob: () -> Unit,
                   private val onProgress: (Double) -> Unit) : Closeable {
    private val env = OrtEnvironment.getEnvironment()
    private val tensors = mutableListOf<OnnxTensor>()
    private var network: OrtSession? = null
    private val assets = context.assets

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
            it.setIntraOpNumThreads(Runtime.getRuntime().availableProcessors().coerceIn(1, 6))
            it.setInterOpNumThreads(1)
            // Retaining decoder workspaces between windows exhausts 4 GB devices.
            it.setCPUArenaAllocator(false)
            it.setMemoryPatternOptimization(false)
            it.addConfigEntry("session.intra_op.allow_spinning", "0")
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
        checkJob()
        val session = checkNotNull(network)
        val outputs = session.outputNames.toList()
        session.run(mapOf("mix" to tensors[0]),
            mapOf(outputs[0] to tensors[1], outputs[1] to tensors[2])).close()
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
