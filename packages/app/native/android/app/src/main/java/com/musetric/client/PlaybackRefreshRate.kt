package com.musetric.client

import android.app.Activity
import android.webkit.JavascriptInterface
import android.webkit.WebView

private const val SCREEN_BRIDGE_NAME = "MusetricScreen"
private const val PLAYBACK_REFRESH_RATE = 60f

private class ScreenBridge(private val activity: Activity) {
  @JavascriptInterface
  fun followPlayback(following: Boolean) {
    activity.runOnUiThread {
      val params = activity.window.attributes
      params.preferredRefreshRate = if (following) PLAYBACK_REFRESH_RATE else 0f
      activity.window.attributes = params
    }
  }
}

internal fun attachPlaybackRefreshRate(activity: Activity, webView: WebView) {
  webView.addJavascriptInterface(ScreenBridge(activity), SCREEN_BRIDGE_NAME)
}
