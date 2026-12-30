package com.musetric.client

import android.content.Intent
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen

class MainActivity : TauriActivity() {
  private var mainWebView: WebView? = null
  private val receivedSongs by lazy { ReceivedSongs(this) }

  override fun onCreate(savedInstanceState: Bundle?) {
    if (!BuildConfig.PUBLISHED) {
      WebView.setWebContentsDebuggingEnabled(true)
    }
    installSplashScreen()
    super.onCreate(savedInstanceState)
    receivedSongs.start(intent, savedInstanceState)
    enableEdgeToEdge()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    receivedSongs.receive(intent)
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    receivedSongs.save(outState)
  }

  override fun onDestroy() {
    super.onDestroy()
    val finished = mainWebView ?: return
    (finished.parent as? ViewGroup)?.removeView(finished)
    finished.destroy()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    mainWebView = webView
    attachPageInsets(this, webView)
    shareDownloads(this, webView)
    attachMediaSession(this, webView)
    attachPlaybackRefreshRate(this, webView)
    attachDeviceLog(this, webView)
    attachEngineClock(webView)
    attachHaptics(webView)
    attachSystemBack(this, webView)
    attachSystemGestures(webView)
    receivedSongs.attach(webView)
  }
}
