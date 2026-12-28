package com.facebook.react.bridge
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.concurrent.LinkedBlockingQueue
annotation class ReactMethod
open class ReactContextBaseJavaModule(context: ReactApplicationContext) {
    open fun getName(): String = ""
    open fun invalidate() {}
}
class ReactApplicationContext {
    val currentActivity: android.view.Activity? = android.view.Activity()
    val events = LinkedBlockingQueue<WritableMap>()
    private val emitter = object : DeviceEventManagerModule.RCTDeviceEventEmitter {
        override fun emit(name: String, params: WritableMap?) { if (params != null) events.add(params) }
    }
    fun <T> getJSModule(type: Class<T>): T = type.cast(emitter)
}
interface Promise { fun resolve(value: Any); fun reject(code: String, error: Throwable) { throw error } }
interface ReadableArray {
    fun getString(index: Int): String? = null
    fun size(): Int
    fun getMap(index: Int): ReadableMap?
    fun getDouble(index: Int): Double
    fun getInt(index: Int) = getDouble(index).toInt()
    fun getArray(index: Int): ReadableArray? = null
}
interface ReadableMap {
    fun getBoolean(key: String): Boolean = error("Missing boolean $key")
    fun getString(key: String): String?; fun getInt(key: String): Int
    fun hasKey(key: String): Boolean; fun getDouble(key: String): Double; fun getArray(key: String): ReadableArray?
}
class WritableArray { val maps=mutableListOf<WritableMap>(); fun pushDouble(value: Double) {}; fun pushMap(value: WritableMap) { maps.add(value) } }
class WritableMap {
    val values = mutableMapOf<String, Any>()
    fun putString(key: String, value: String) { values[key] = value }
    fun putBoolean(key: String, value: Boolean) { values[key] = value }
    fun putDouble(key: String, value: Double) { values[key] = value }
    fun putInt(key: String, value: Int) { values[key] = value }
    fun putArray(key: String, value: WritableArray) { values[key] = value }
    fun merge(other: WritableMap) { values.putAll(other.values) }
}
object Arguments { fun createMap() = WritableMap(); fun createArray() = WritableArray() }
