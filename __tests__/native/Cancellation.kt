package android.os

object Build { object VERSION { const val SDK_INT = 33 } }
object Process {
    const val THREAD_PRIORITY_AUDIO = -16
    fun setThreadPriority(priority: Int) {}
}

class CancellationSignal {
    @Volatile var isCanceled = false
        private set
    fun cancel() { isCanceled = true }
}
