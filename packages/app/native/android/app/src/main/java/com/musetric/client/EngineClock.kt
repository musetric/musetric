package com.musetric.client

import android.webkit.JavascriptInterface
import android.webkit.WebView

private const val CLOCK_NAME = "MusetricClock"
private const val NANOS_PER_MILLI = 1_000_000.0

private class EngineClock {
  @JavascriptInterface
  fun now(): Double = System.nanoTime() / NANOS_PER_MILLI
}

internal fun attachEngineClock(webView: WebView) {
  webView.addJavascriptInterface(EngineClock(), CLOCK_NAME)
}
