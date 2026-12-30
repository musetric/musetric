package com.musetric.client

import android.content.res.Configuration
import android.view.ViewGroup
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import kotlin.math.max
import kotlin.math.min

private const val TABLET_WIDTH_DP = 600
private const val SWIPED_BARS_MILLISECONDS = 3000L

private class PageInsets(
  private val activity: AppCompatActivity,
  private val webView: WebView,
) {
  private val bars =
    WindowCompat.getInsetsController(activity.window, webView).apply {
      systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_DEFAULT
    }
  private val hideBars = Runnable { bars.hide(WindowInsetsCompat.Type.systemBars()) }

  fun turn() {
    webView.removeCallbacks(hideBars)
    if (isPhoneOnItsSide()) {
      hideBars.run()
    } else {
      bars.show(WindowInsetsCompat.Type.systemBars())
    }
    ViewCompat.requestApplyInsets(webView)
  }

  fun apply(windowInsets: WindowInsetsCompat) {
    if (isPhoneOnItsSide()) {
      applyOnItsSide(windowInsets)
      return
    }
    val insets =
      windowInsets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime(),
      )
    setPadding(insets.left, insets.top, insets.right, insets.bottom)
  }

  private fun applyOnItsSide(windowInsets: WindowInsetsCompat) {
    webView.removeCallbacks(hideBars)
    if (areBarsVisible(windowInsets)) {
      webView.postDelayed(hideBars, SWIPED_BARS_MILLISECONDS)
    }
    val cutout = windowInsets.getInsets(WindowInsetsCompat.Type.displayCutout())
    val keyboard = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
    val side = min(cutout.left, cutout.right)
    setPadding(side, cutout.top, side, max(cutout.bottom, keyboard.bottom))
  }

  private fun areBarsVisible(windowInsets: WindowInsetsCompat): Boolean =
    windowInsets.isVisible(WindowInsetsCompat.Type.statusBars()) ||
      windowInsets.isVisible(WindowInsetsCompat.Type.navigationBars())

  private fun isPhoneOnItsSide(): Boolean {
    val configuration = activity.resources.configuration
    return configuration.orientation == Configuration.ORIENTATION_LANDSCAPE &&
      configuration.smallestScreenWidthDp < TABLET_WIDTH_DP &&
      !activity.isInMultiWindowMode
  }

  private fun setPadding(left: Int, top: Int, right: Int, bottom: Int) {
    val container = webView.parent as? ViewGroup ?: webView
    container.setPadding(left, top, right, bottom)
  }
}

internal fun attachPageInsets(activity: AppCompatActivity, webView: WebView) {
  val pageInsets = PageInsets(activity, webView)
  ViewCompat.setOnApplyWindowInsetsListener(webView) { _, windowInsets ->
    pageInsets.apply(windowInsets)
    WindowInsetsCompat.CONSUMED
  }
  activity.addOnConfigurationChangedListener { pageInsets.turn() }
  pageInsets.turn()
}
