package com.freetune

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.view.Gravity
import android.widget.*
import com.facebook.react.bridge.Callback
import com.facebook.react.bridge.PromiseImpl
import com.facebook.react.bridge.WritableMap
import java.util.UUID

// Pass only a one-use identifier through the URL. No lyrics or audio go into intents.
internal object TileMatch {
    private var pending: Triple<String, Long, WritableMap>? = null

    @Synchronized fun save(song: WritableMap): String {
        val id = UUID.randomUUID().toString()
        pending = Triple(id, SystemClock.elapsedRealtime(), song)
        return id
    }

    @Synchronized fun take(id: String): WritableMap? {
        val match = pending ?: return null
        if (match.first != id) return null
        pending = null
        return match.third.takeIf { SystemClock.elapsedRealtime() - match.second < 120_000 }
    }
}

// A visible dialog owns the microphone. The React activity only starts on a match.
class RecognitionOverlayActivity : Activity() {
    private var engine: SongRecognitionModule? = null
    private lateinit var status: TextView
    private lateinit var spinner: ProgressBar
    private lateinit var stop: Button
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (state != null) { finish(); return }
        window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        setFinishOnTouchOutside(true)
        val gold = Color.rgb(255, 211, 111)
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(20), dp(24), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.rgb(19, 17, 15))
                cornerRadius = dp(24).toFloat()
            }
        }
        spinner = ProgressBar(this).apply { indeterminateDrawable.setTint(gold) }
        panel.addView(FrameLayout(this).apply {
            addView(spinner, dp(84), dp(84))
            addView(ImageView(context).apply {
                setImageResource(R.drawable.ic_recognize_song)
                setColorFilter(gold)
            }, FrameLayout.LayoutParams(dp(44), dp(44), Gravity.CENTER))
        })
        status = TextView(this).apply {
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            setPadding(0, dp(8), 0, dp(4))
            setText(R.string.recognition_listening)
        }
        panel.addView(status)
        stop = Button(this, null, android.R.attr.borderlessButtonStyle).apply {
            setTextColor(gold)
            setText(R.string.recognition_stop)
            setOnClickListener { finish() }
        }
        panel.addView(stop)
        setContentView(panel)
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            listen()
        } else requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 1)
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        if (isFinishing || isDestroyed || code != 1) return
        if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) listen()
        else message(R.string.recognition_permission)
    }

    private fun listen() {
        val recognition = SongRecognitionModule(applicationContext)
        engine = recognition
        recognition.recognizeMicrophone(PromiseImpl(Callback { values ->
            val song = values.firstOrNull() as? WritableMap
            runOnUiThread {
                if (isFinishing || engine !== recognition) return@runOnUiThread
                if (song == null || song.getString("title").isNullOrBlank()) {
                    message(R.string.recognition_no_match)
                } else {
                    val id = TileMatch.save(song)
                    startActivity(Intent(Intent.ACTION_VIEW,
                        Uri.parse("freetune://recognize/result?autoStart=true&requestId=$id"),
                        this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    finish()
                }
            }
        }, Callback {
            runOnUiThread {
                if (!isFinishing && engine === recognition) message(R.string.recognition_error)
            }
        }))
    }

    private fun message(text: Int) {
        spinner.visibility = ProgressBar.INVISIBLE
        status.setText(text)
        stop.setText(android.R.string.ok)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        finish()
    }

    override fun onStop() {
        engine?.invalidate()
        engine = null
        super.onStop()
        if (!isFinishing) finish()
    }
}
