package com.freetune

import android.content.Context
import android.graphics.Matrix
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/** Full-bleed artwork; center the visible brand, not its transparent margins. */
class SplashLayout(context: Context, attrs: AttributeSet?) : FrameLayout(context, attrs) {
  private var safeInsets = Insets.NONE

  init {
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      safeInsets = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      positionBrand()
      insets
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    ViewCompat.requestApplyInsets(this)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    positionBrand()
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    cropBrandImage(R.id.splash_mark_image, RectF(0f, 12f, 1230f, 1212f))
    cropBrandImage(R.id.splash_wordmark_image, RectF(137f, 59f, 702f, 175f))
  }

  private fun cropBrandImage(id: Int, visibleBounds: RectF) {
    val image = findViewById<ImageView>(id) ?: return
    image.imageMatrix = Matrix().apply {
      setRectToRect(visibleBounds, RectF(0f, 0f, image.width.toFloat(), image.height.toFloat()), Matrix.ScaleToFit.CENTER)
    }
  }

  private fun positionBrand() {
    val brand = findViewById<View>(R.id.splash_branding) ?: return
    val density = resources.displayMetrics.density
    val availableWidth = width - safeInsets.left - safeInsets.right
    val availableHeight = height - safeInsets.top - safeInsets.bottom
    val scale = minOf(1f, (availableWidth - 48 * density) / (224 * density),
      (availableHeight - 48 * density) / (224 * density)).coerceAtLeast(0.1f)
    brand.scaleX = scale
    brand.scaleY = scale
    // The guitar's center line is x=510 in the 941x1672 center-cropped artwork.
    val artworkScale = maxOf(width / 941f, height / 1672f)
    brand.translationX = (510f - 941f / 2f) * artworkScale
  }
}
