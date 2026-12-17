package com.freetune

import android.util.Base64
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/** Fixed-length binary uploads without a per-byte progress stream. */
class ModalUpload(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val workers = Executors.newFixedThreadPool(5)
    private val pending = ConcurrentHashMap<String, HttpURLConnection>()
    private val endpoint = URL("https://pro100dimka-and--freetune-analysis.us-east.modal.run/v1/part")

    override fun getName() = "ModalUpload"

    @ReactMethod
    fun send(id: String, token: String, index: Int, data: String, promise: Promise) {
        if (!token.matches(Regex("[0-9a-f]{64}")) || index !in 0..2047 || data.length > 1398104) {
            promise.reject("InvalidPart", "Invalid upload part")
            return
        }
        val connection = endpoint.openConnection() as HttpURLConnection
        pending[id] = connection
        workers.execute {
            try {
                val bytes = Base64.decode(data, Base64.NO_WRAP)
                connection.apply {
                    instanceFollowRedirects = false
                    connectTimeout = 15000
                    readTimeout = 50000
                    requestMethod = "PUT"
                    doOutput = true
                    setFixedLengthStreamingMode(bytes.size)
                    setRequestProperty("X-Upload", token)
                    setRequestProperty("X-Index", index.toString())
                    setRequestProperty("Content-Type", "application/octet-stream")
                }
                if (pending[id] !== connection) throw java.io.IOException()
                connection.outputStream.use { it.write(bytes) }
                promise.resolve(connection.responseCode)
            } catch (_: Exception) {
                promise.reject("PartFailed", "Upload interrupted")
            } finally {
                pending.remove(id)
                connection.disconnect()
            }
        }
    }

    @ReactMethod
    fun cancel(id: String) {
        pending.remove(id)?.disconnect()
    }

    override fun invalidate() {
        pending.keys.forEach { cancel(it) }
        workers.shutdownNow()
        super.invalidate()
    }
}
