package com.freetune

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.CancellationSignal
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.chaquo.python.PyException
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.Closeable
import java.io.File
import java.io.FileDescriptor
import java.security.MessageDigest
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** File decoding and analysis stay on the worker; only the chord timeline crosses the bridge. */
class OfflineChordAnalysisModule(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {
    private val worker = Executors.newSingleThreadExecutor()
    private val fileWorkers = ThreadPoolExecutor(2, 2, 0, TimeUnit.SECONDS, ArrayBlockingQueue<Runnable>(2))
    private val cancellationWorker = ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, ArrayBlockingQueue<Runnable>(4))
    private val lock = Any()
    private var active: ChordAnalysisJob? = null
    private var invalidated = false

    override fun getName() = "OfflineChordAnalysis"

    @ReactMethod
    fun analyzeFile(uri: String, promise: Promise) = submit(uri, null, promise)

    @ReactMethod
    fun transcriptionClip(uri: String, start: Double, promise: Promise) {
        if (!start.isFinite() || start !in 0.0..885.0) {
            promise.reject("FileUnavailable", "Invalid audio window")
            return
        }
        submit(uri, start, promise)
    }

    private fun submit(uri: String, clipStart: Double?, promise: Promise) {
        if (!uri.startsWith("file://") && !uri.startsWith("content://")) {
            promise.reject("FileUnavailable", "Choose a local audio file")
            return
        }
        val job: ChordAnalysisJob
        synchronized(lock) {
            if (invalidated) { promise.reject("AnalysisUnsupported", "Module unavailable"); return }
            if (active != null) { promise.reject("Busy", "Analysis is already running"); return }
            job = ChordAnalysisJob()
            active = job
        }
        try {
            worker.execute {
                var result: String? = null
                var failure: Throwable? = null
                try {
                    job.check()
                    result = readFile(Uri.parse(uri), job, clipStart)
                    job.check()
                } catch (error: Exception) {
                    failure = error
                } catch (error: LinkageError) {
                    failure = IllegalStateException("AnalysisUnsupported", error)
                }
                val waiters = synchronized(lock) {
                    if (active === job) active = null
                    job.waiters.toList().also { job.waiters.clear() }
                }
                val code = when {
                    job.cancelled.get() -> "Cancelled"
                    job.expired.get() -> "FileReadTimeout"
                    failure == null -> null
                    failure.message in ERROR_CODES -> failure.message
                    failure is SecurityException || failure is java.io.FileNotFoundException -> "FileUnavailable"
                    failure is PyException -> "AudioAnalysisFailed"
                    else -> "AudioDecodeFailed"
                }
                if (code != null) {
                    if (BuildConfig.DEBUG && failure != null && !job.cancelled.get())
                        android.util.Log.e("FreeTuneScore", code, failure)
                    job.clip.getAndSet(null)?.delete()
                    promise.reject(code, code, failure)
                } else {
                    job.clip.set(null)
                    promise.resolve(result)
                }
                waiters.forEach { it.resolve(null) }
            }
        } catch (_: RejectedExecutionException) {
            synchronized(lock) { if (active === job) active = null }
            promise.reject("AnalysisUnsupported", "Module unavailable")
        }
    }

    @ReactMethod
    fun cancel(promise: Promise) {
        val job = synchronized(lock) {
            val current = active
            if (current != null) {
                current.cancelled.set(true)
                current.waiters.add(promise)
            }
            current
        }
        if (job == null) promise.resolve(null) else stop(job)
    }

    private fun stop(job: ChordAnalysisJob, expired: Boolean = false) {
        if (expired) job.expired.set(true) else job.cancelled.set(true)
        job.task?.let { it.cancel(true); fileWorkers.remove(it) }
        job.started.countDown()
        // A remote document provider may block cancellation/close. Keep that off the bridge.
        runCatching { cancellationWorker.execute {
            runCatching { job.signal.cancel() }
            runCatching { job.asset.getAndSet(null)?.close() }
        } }
    }

    private fun readFile(uri: Uri, job: ChordAnalysisJob, clipStart: Double?): String {
        val task = FutureTask {
            job.started.countDown()
            job.check()
            // This worker owns the core and every descriptor until its finally block runs,
            // even when a document provider ignores cancellation and returns much later.
            decodeFile(uri, job, clipStart).also { job.check() }
        }
        job.task = task
        job.check()
        try { fileWorkers.execute(task) }
        catch (error: RejectedExecutionException) { task.cancel(false); throw IllegalStateException("Busy", error) }
        if (job.cancelled.get()) fileWorkers.remove(task)
        if (!job.started.await(1, TimeUnit.SECONDS)) {
            task.cancel(true)
            fileWorkers.remove(task)
            throw IllegalStateException("Busy")
        }
        job.check()
        return try { task.get(if (clipStart == null) 1800L else 180L, TimeUnit.SECONDS) }
        catch (error: TimeoutException) { stop(job, expired = true); throw IllegalStateException("FileReadTimeout", error) }
        catch (error: CancellationException) { job.check(); throw IllegalStateException("Cancelled", error) }
        catch (error: ExecutionException) { throw error.cause ?: error }
    }

    // Hash only the selected asset range. pread leaves the decoder's offset alone.
    private fun scoreFile(fd: FileDescriptor, offset: Long, length: Long, job: ChordAnalysisJob): File? {
        if (length !in 1L..256L * 1024 * 1024) return null
        val hash = MessageDigest.getInstance("SHA-256")
        val block = ByteArray(128 * 1024)
        var pos = 0L
        while (pos < length) {
            job.check()
            val size = try {
                Os.pread(fd, block, 0, minOf(length - pos, block.size.toLong()).toInt(), offset + pos)
            } catch (_: ErrnoException) { return null }
            if (size <= 0) return null
            hash.update(block, 0, size)
            pos += size
        }
        val key = android.util.Base64.encodeToString(hash.digest(), android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP)
        @Suppress("DEPRECATION")
        val build = context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime
        return File(context.cacheDir, "stem-scores/$build-$key.json")
    }

    private fun remember(file: File, result: String) {
        // App-private, bounded, best effort. Never cache source audio.
        val dir = file.parentFile ?: return
        dir.mkdirs()
        val tmp = File.createTempFile("score", ".tmp", dir)
        try {
            tmp.writeText(result)
            if (tmp.length() > 8_388_608 || !tmp.renameTo(file)) return
            dir.listFiles()?.filter { it != file && it.extension == "json" }
                ?.sortedByDescending { it.lastModified() }?.drop(7)?.forEach { it.delete() }
        } finally { tmp.delete() }
    }

    private fun decodeFile(uri: Uri, job: ChordAnalysisJob, clipStart: Double?): String {
        var lastPercent = -1
        fun report(fraction: Double) {
            val percent = (fraction * 100).toInt().coerceIn(0, 100)
            if (percent <= lastPercent || clipStart != null || !context.hasActiveReactInstance()) return
            job.check()
            lastPercent = percent
            context.emitDeviceEvent("FreeTuneAnalysisProgress", percent)
        }
        report(0.0)
        val extractor = MediaExtractor()
        var decoder: MediaCodec? = null
        var asset: android.content.res.AssetFileDescriptor? = null
        var staged: File? = null
        var work: File? = null
        var output: java.io.BufferedOutputStream? = null
        var stems: AndroidStems? = null
        var early: FutureTask<String>? = null
        fun recognize(model: AndroidStems, folder: File, hz: Int, streaming: Boolean): String {
            job.check()
            synchronized(Python::class.java) {
                if (!Python.isStarted()) Python.start(AndroidPlatform(context))
            }
            return model.use {
                Python.getInstance().getModule("mobile_score")
                    .callAttr("recognize", folder.path, hz, model, streaming).toString()
            }
        }
        try {
            job.check()
            asset = context.contentResolver.openAssetFileDescriptor(uri, "r", job.signal)
                ?: throw IllegalStateException("FileUnavailable")
            job.asset.set(asset)
            job.check()
            val seekable = try {
                Os.lseek(asset.fileDescriptor, 0, OsConstants.SEEK_CUR)
                true
            } catch (error: ErrnoException) {
                if (error.errno != OsConstants.ESPIPE) throw error
                false
            }
            if (!seekable) {
                // Document providers may return a pipe. MediaExtractor seeks while sniffing.
                staged = File.createTempFile("freetune-import-", ".audio", context.cacheDir)
                asset.createInputStream().use { input ->
                    staged.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            job.check()
                            val count = input.read(buffer)
                            if (count < 0) break
                            output.write(buffer, 0, count)
                        }
                    }
                }
                job.asset.compareAndSet(asset, null)
                job.check()
                staged.inputStream().use { extractor.setDataSource(it.fd) }
            } else if (asset.length >= 0) {
                extractor.setDataSource(asset.fileDescriptor, asset.startOffset, asset.length)
            } else extractor.setDataSource(asset.fileDescriptor)
            job.check()
            val cache = when {
                clipStart != null -> null
                staged != null -> staged.inputStream().use { scoreFile(it.fd, 0, staged.length(), job) }
                else -> scoreFile(asset.fileDescriptor, asset.startOffset, asset.length, job)
            }
            if (cache != null && cache.length() in 1L..8_388_608L) {
                val result = runCatching { cache.readText() }.getOrNull()
                if (result != null && result.endsWith("}")) {
                    if (BuildConfig.DEBUG) android.util.Log.i("FreeTuneStems", "Score cache hit")
                    report(1.0)
                    return result
                }
            }
            val track = (0 until extractor.trackCount).firstOrNull {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: throw IllegalStateException("NoAudioTrack")
            extractor.selectTrack(track)
            val clipStartUs = clipStart?.let { (it * 1_000_000).toLong() }
            val clipEndUs = clipStartUs?.plus(15_000_000)
            if (clipStartUs != null && clipStartUs > 0)
                extractor.seekTo(clipStartUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
            val format = extractor.getTrackFormat(track)
            if (format.containsKey(MediaFormat.KEY_DURATION) && format.getLong(MediaFormat.KEY_DURATION) > 900_000_000L)
                throw IllegalStateException("AudioTooLong")
            val mime = format.getString(MediaFormat.KEY_MIME) ?: throw IllegalStateException("UnsupportedAudio")
            var rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            checkFormat(rate, channels)
            var encoding = AudioFormat.ENCODING_PCM_16BIT
            decoder = MediaCodec.createDecoderByType(mime)
            decoder.configure(format, null, null, 0)
            decoder.start()
            val clipPcm = clipStart?.let { ByteBuffer.allocate(15 * 16000 * 2).order(ByteOrder.LITTLE_ENDIAN) }
            val stereo16 = ShortArray(16384)
            val floats = FloatArray(stereo16.size)
            val block = ByteBuffer.allocate(65536).order(ByteOrder.LITTLE_ENDIAN)
            var framesWritten = 0L
            if (clipPcm == null) {
                work = File(context.cacheDir, "stems-" + java.util.UUID.randomUUID()).also { check(it.mkdir()) }
                output = File(work, "mix.f32").outputStream().buffered()
                stems = AndroidStems(context, work, job::check, ::report)
            }
            var overlap = stems?.canOverlapDecode() == true
            val resampler = ChordPcmStream(rate) { samples, count ->
                job.check()
                if (clipPcm != null) {
                    repeat(minOf(count, clipPcm.remaining() / 2)) { clipPcm.putShort(samples[it]) }
                }
            }
            val info = MediaCodec.BufferInfo()
            var inputDone = false
            var outputDone = false
            var clipDone = false
            while (!outputDone && !clipDone) {
                job.check()
                // Feed available codec slots before waiting for output. Do not
                // block on input while decoded frames may hold every output slot.
                // Keep clip extraction on its original single-frame schedule.
                val batch = if (clipPcm == null) 8 else 1
                if (!inputDone) {
                    for (slot in 0 until batch) {
                        val index = decoder.dequeueInputBuffer(if (batch == 1) 10_000L else 0L)
                        if (index < 0) break
                        val input = decoder.getInputBuffer(index) ?: throw IllegalStateException("AudioDecodeFailed")
                        val size = extractor.readSampleData(input, 0)
                        job.check()
                        if (size < 0) {
                            decoder.queueInputBuffer(index, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                            break
                        } else {
                            decoder.queueInputBuffer(index, 0, size, extractor.sampleTime, 0)
                            extractor.advance()
                        }
                    }
                }
                val index = decoder.dequeueOutputBuffer(info, 10_000)
                if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    val actual = decoder.outputFormat
                    val actualRate = actual.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    channels = actual.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    checkFormat(actualRate, channels)
                    if (actualRate != rate) {
                        if (framesWritten > 0) throw IllegalStateException("UnsupportedPcmFormat")
                        resampler.setRate(actualRate)
                        rate = actualRate
                    }
                    encoding = if (actual.containsKey(MediaFormat.KEY_PCM_ENCODING))
                        actual.getInteger(MediaFormat.KEY_PCM_ENCODING) else AudioFormat.ENCODING_PCM_16BIT
                    if (encoding != AudioFormat.ENCODING_PCM_16BIT && encoding != AudioFormat.ENCODING_PCM_FLOAT)
                        throw IllegalStateException("UnsupportedPcmFormat")
                } else if (index >= 0) {
                    try {
                        if (info.size > 0) {
                            val bytes = decoder.getOutputBuffer(index) ?: throw IllegalStateException("AudioDecodeFailed")
                            bytes.position(info.offset)
                            bytes.limit(info.offset + info.size)
                            bytes.order(ByteOrder.LITTLE_ENDIAN)
                            val frameBytes = channels * if (encoding == AudioFormat.ENCODING_PCM_FLOAT) 4 else 2
                            if (bytes.remaining() % frameBytes != 0) throw IllegalStateException("UnsupportedPcmFormat")
                            val frames = bytes.remaining() / frameBytes
                            if (output != null && channels == 2 && encoding == AudioFormat.ENCODING_PCM_16BIT) {
                                framesWritten += frames
                                if (framesWritten > 900L * rate) throw IllegalStateException("AudioTooLong")
                                val samples = bytes.asShortBuffer()
                                while (samples.hasRemaining()) {
                                    val count = minOf(stereo16.size, samples.remaining(), block.remaining() / 4)
                                    samples.get(stereo16, 0, count)
                                    for (i in 0 until count) floats[i] = stereo16[i] * (1f / 32768)
                                    block.asFloatBuffer().put(floats, 0, count)
                                    block.position(block.position() + count * 4)
                                    if (!block.hasRemaining()) {
                                        output.write(block.array())
                                        block.clear()
                                    }
                                }
                            } else for (frame in 0 until frames) {
                                if ((frame and 2047) == 0) job.check()
                                var mono = 0.0
                                var left = 0.0
                                repeat(channels) { channel ->
                                    val sample = if (encoding == AudioFormat.ENCODING_PCM_FLOAT)
                                        bytes.float.toDouble() * 32768.0 else bytes.short.toDouble()
                                    if (!sample.isFinite()) throw IllegalStateException("UnsupportedPcmFormat")
                                    mono += sample
                                    if (channel == 0) left = sample
                                }
                                if (output != null) {
                                    if (++framesWritten > 900L * rate) throw IllegalStateException("AudioTooLong")
                                    if (block.remaining() < 8) {
                                        output.write(block.array(), 0, block.position())
                                        block.clear()
                                    }
                                    val right = if (channels == 1) left else (mono - left) / (channels - 1)
                                    block.putFloat((left / 32768).toFloat())
                                    block.putFloat((right / 32768).toFloat())
                                    continue
                                }
                                if (clipStartUs != null && clipEndUs != null) {
                                    val timeUs = info.presentationTimeUs + frame * 1_000_000L / rate
                                    if (timeUs >= clipEndUs) { clipDone = true; break }
                                    if (timeUs < clipStartUs) continue
                                }
                                resampler.append(mono / channels)
                            }
                        }
                        outputDone = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                    } finally {
                        decoder.releaseOutputBuffer(index, false)
                    }
                    // After the first output frame the sample rate is fixed.
                    // Publish complete stereo frames only. The decoder owns the file
                    // until finishDecode; Python reads just the immutable prefix.
                    if (overlap && framesWritten > 0 && !outputDone) {
                        overlap = false
                        val model = checkNotNull(stems)
                        val folder = checkNotNull(work)
                        val hz = rate
                        val task = FutureTask { recognize(model, folder, hz, true) }
                        Thread(task, "FreeTune-separate").start()
                        early = task
                    }
                }
            }
            job.check()
            if (clipPcm != null) {
                resampler.finish()
                return writeClip(clipPcm, job)
            }
            if (framesWritten < rate) throw IllegalStateException("AudioTooShort")
            output!!.write(block.array(), 0, block.position())
            output.close()
            output = null
            decoder.stop()
            decoder.release()
            decoder = null
            val model = checkNotNull(stems)
            model.finishDecode(true)
            val result = try {
                early?.get() ?: recognize(model, checkNotNull(work), rate, false)
            } catch (error: ExecutionException) { throw error.cause ?: error }
            job.check()
            if (cache != null) runCatching { remember(cache, result) }
            return result
        } finally {
            // Never remove mapped tensors under a running inference, including
            // cancellation while the decoder is blocked on a document provider.
            val task = early
            if (task != null && !task.isDone) {
                stems?.finishDecode(false)
                var interrupted = false
                while (!task.isDone) {
                    try { task.get() }
                    catch (_: InterruptedException) { interrupted = true }
                    catch (_: ExecutionException) { break }
                }
                if (interrupted) Thread.currentThread().interrupt()
            }
            runCatching { output?.close() }
            work?.deleteRecursively()
            runCatching { decoder?.stop() }
            runCatching { decoder?.release() }
            runCatching { extractor.release() }
            if (job.asset.compareAndSet(asset, null)) runCatching { asset?.close() }
            staged?.delete()
        }
    }

    private fun writeClip(pcm: ByteBuffer, job: ChordAnalysisJob): String {
        val bytes = pcm.position()
        if (bytes < 32000) throw IllegalStateException("AudioTooShort")
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        header.put("RIFF".toByteArray(Charsets.US_ASCII)).putInt(bytes + 36)
        header.put("WAVEfmt ".toByteArray(Charsets.US_ASCII)).putInt(16)
        header.putShort(1).putShort(1).putInt(16000).putInt(32000).putShort(2).putShort(16)
        header.put("data".toByteArray(Charsets.US_ASCII)).putInt(bytes)
        val output = File.createTempFile("freetune-lyrics-", ".wav", context.cacheDir)
        job.clip.set(output)
        try {
            output.outputStream().use {
                it.write(header.array())
                it.write(pcm.array(), 0, bytes)
            }
            job.check()
            return Uri.fromFile(output).toString()
        } catch (error: Exception) {
            output.delete()
            throw error
        }
    }

    override fun invalidate() {
        synchronized(lock) {
            invalidated = true
            active?.let { stop(it) }
        }
        // Let an admitted task run its cancellation/settlement path even if it has not started.
        worker.shutdown()
        fileWorkers.shutdownNow()
        cancellationWorker.shutdown()
        super.invalidate()
    }

    companion object {
        private val ERROR_CODES = setOf("AnalysisUnsupported", "Busy", "Cancelled", "FileReadTimeout", "FileUnavailable",
            "AudioTooShort", "AudioTooLong", "NoAudioTrack", "UnsupportedAudio", "UnsupportedPcmFormat",
            "AudioDecodeFailed", "AudioAnalysisFailed")

        private fun checkFormat(rate: Int, channels: Int) {
            if (rate !in 8000..384000 || channels !in 1..32) throw IllegalStateException("UnsupportedAudio")
        }

    }
}

private class ChordAnalysisJob {
    val signal = CancellationSignal()
    val asset = AtomicReference<Closeable?>()
    val clip = AtomicReference<File?>()
    val cancelled = AtomicBoolean(false)
    val expired = AtomicBoolean(false)
    val started = CountDownLatch(1)
    @Volatile var task: FutureTask<String>? = null
    val waiters = mutableListOf<Promise>() // guarded by the module lock

    fun check() {
        if (cancelled.get() || Thread.currentThread().isInterrupted || task?.isCancelled == true)
            throw IllegalStateException("Cancelled")
        if (expired.get()) throw IllegalStateException("FileReadTimeout")
    }
}
