package com.musetric.client

import android.app.Activity
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.view.Window
import android.webkit.JavascriptInterface
import android.webkit.WebView
import java.time.Instant
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.roundToInt

private const val LOG_BRIDGE_NAME = "MusetricLog"
private const val SHOWN_ENDS = 4

private val endReasons =
  mapOf(
    ApplicationExitInfo.REASON_ANR to "did not respond",
    ApplicationExitInfo.REASON_CRASH to "crash",
    ApplicationExitInfo.REASON_CRASH_NATIVE to "native crash",
    ApplicationExitInfo.REASON_DEPENDENCY_DIED to "a dependency died",
    ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE to "too much of a resource",
    ApplicationExitInfo.REASON_EXIT_SELF to "ended itself",
    ApplicationExitInfo.REASON_FREEZER to "freezer",
    ApplicationExitInfo.REASON_INITIALIZATION_FAILURE to "did not start",
    ApplicationExitInfo.REASON_LOW_MEMORY to "low memory",
    ApplicationExitInfo.REASON_OTHER to "another reason",
    ApplicationExitInfo.REASON_PACKAGE_UPDATED to "app updated",
    ApplicationExitInfo.REASON_PERMISSION_CHANGE to "a permission changed",
    ApplicationExitInfo.REASON_SIGNALED to "signal",
    ApplicationExitInfo.REASON_USER_REQUESTED to "asked by the user",
    ApplicationExitInfo.REASON_USER_STOPPED to "the user's profile stopped",
  )

private class LogBridge(private val activity: Activity) {
  private val drawn = AtomicInteger()
  private val handler by lazy {
    Handler(HandlerThread("musetric-frames").apply { start() }.looper)
  }
  private var listener: Window.OnFrameMetricsAvailableListener? = null

  @JavascriptInterface
  fun countFrames(counting: Boolean) {
    activity.runOnUiThread {
      listener?.let(activity.window::removeOnFrameMetricsAvailableListener)
      listener = null
      if (counting) {
        val next =
          Window.OnFrameMetricsAvailableListener { _, _, dropped ->
            drawn.addAndGet(1 + dropped)
          }
        activity.window.addOnFrameMetricsAvailableListener(next, handler)
        listener = next
      }
    }
  }

  @JavascriptInterface fun takeFrameCount(): Int = drawn.getAndSet(0)

  @JavascriptInterface
  fun readDevice(): String {
    val power = activity.getSystemService(PowerManager::class.java)
    val rate = activity.display?.refreshRate?.roundToInt()
    val saving = if (power.isPowerSaveMode) "on" else "off"
    return "${Build.MODEL}, Android ${Build.VERSION.RELEASE}, $rate Hz, " +
      "power saving $saving, heat ${power.currentThermalStatus}"
  }

  @JavascriptInterface
  fun readLastEnds(): String {
    val manager = activity.getSystemService(ActivityManager::class.java)
    return manager
      .getHistoricalProcessExitReasons(null, 0, SHOWN_ENDS)
      .joinToString("; ") { end ->
        val reason = endReasons[end.reason] ?: "reason ${end.reason}"
        "${Instant.ofEpochMilli(end.timestamp)} $reason (${end.status}, " +
          "importance ${end.importance}, ${end.pss / 1024} MB)"
      }
      .ifEmpty { "none" }
  }
}

internal fun attachDeviceLog(activity: Activity, webView: WebView) {
  webView.addJavascriptInterface(LogBridge(activity), LOG_BRIDGE_NAME)
}
