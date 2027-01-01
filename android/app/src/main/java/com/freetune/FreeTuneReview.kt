package com.freetune

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.google.android.play.core.review.ReviewManagerFactory
import java.util.concurrent.TimeUnit

class FreeTuneReview(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val main = Handler(Looper.getMainLooper())
    private val prefs = context.getSharedPreferences("FreeTuneReview", Context.MODE_PRIVATE)
    private var pending = false
    @Volatile private var disposed = false

    override fun getName() = "FreeTuneReview"

    @ReactMethod
    fun songSaved() {
        main.post {
            if (disposed) return@post
            val count = (prefs.getInt("savedSongs", 0) + 1).coerceAtMost(3)
            prefs.edit().putInt("savedSongs", count).apply()
            if (count < 3 || pending || !eligible()) return@post
            val activity = reactApplicationContext.currentActivity ?: return@post
            pending = true
            main.postDelayed({ requestReview(activity) }, 2000L)
        }
    }

    private fun eligible(): Boolean =
        prefs.getString("lastVersion", null) != BuildConfig.VERSION_NAME &&
            System.currentTimeMillis() - prefs.getLong("lastDate", 0L) >= TimeUnit.DAYS.toMillis(120)

    private fun canPrompt(activity: Activity): Boolean =
        !disposed && reactApplicationContext.currentActivity === activity &&
            !activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus() && eligible()

    private fun requestReview(activity: Activity) {
        if (!canPrompt(activity)) {
            pending = false
            return
        }
        // A missing Play Store or a failed request must never interrupt song saving.
        try {
            val manager = ReviewManagerFactory.create(reactApplicationContext)
            manager.requestReviewFlow().addOnCompleteListener { task ->
                pending = false
                if (task.isSuccessful && canPrompt(activity)) {
                    try {
                        manager.launchReviewFlow(activity, task.result)
                        // Play does not reveal whether the sheet was displayed.
                        prefs.edit().putString("lastVersion", BuildConfig.VERSION_NAME)
                            .putLong("lastDate", System.currentTimeMillis())
                            .putInt("savedSongs", 0).apply()
                    } catch (_: RuntimeException) {
                        // Leave the next save eligible if Play cannot start.
                    }
                }
            }
        } catch (_: RuntimeException) {
            pending = false
        }
    }

    override fun invalidate() {
        disposed = true
        main.removeCallbacksAndMessages(null)
        super.invalidate()
    }
}
