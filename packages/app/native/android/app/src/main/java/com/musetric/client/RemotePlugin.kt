package com.musetric.client

import android.app.Activity
import android.os.SystemClock
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

private const val OUTPUT_GONE_ORDER = "outputGone"
private const val PLAY_WITHOUT_FOCUS_ORDER = "playWithoutFocus"
private const val PAGE_GONE_ORDER = "pageGone"

internal class NowPlaying(
  val playing: Boolean,
  val speed: Float,
  val durationMs: Long,
  private val shownMs: Long,
) {
  private val shownAt = SystemClock.elapsedRealtime()

  val positionMs: Long
    get() {
      val passed = if (playing) SystemClock.elapsedRealtime() - shownAt else 0
      return shownMs + (passed * speed).toLong()
    }
}

internal object NativeEngine {
  private var orders: Channel? = null
  private var renewPage: () -> Unit = {}
  var now: NowPlaying? = null
    private set

  var onShow: (NowPlaying?) -> Unit = {}

  val open: Boolean
    get() = orders != null

  fun follow(channel: Channel?) {
    orders = channel
  }

  fun show(next: NowPlaying?) {
    now = next
    onShow(next)
  }

  fun order(name: String, positionMs: Long? = null) {
    val order = JSObject().put("order", name)
    if (positionMs != null) {
      order.put("seconds", positionMs / 1000.0)
    }
    orders?.send(order)
  }

  fun loseOutput() = order(OUTPUT_GONE_ORDER)

  fun missAudioFocus() = order(PLAY_WITHOUT_FOCUS_ORDER)

  fun losePage(renew: () -> Unit) {
    renewPage = renew
    if (open) {
      order(PAGE_GONE_ORDER)
    } else {
      closeWithoutPage()
    }
  }

  fun closeWithoutPage() {
    renewPage()
    renewPage = {}
  }
}

private fun milliseconds(seconds: Double): Long = (seconds * 1000).toLong()

@InvokeArg
class FollowArgs {
  lateinit var orders: Channel
}

@InvokeArg
class ShowArgs {
  var playing = false
  var seconds = 0.0
  var speed = 0f
  var duration = 0.0
}

@TauriPlugin
class RemotePlugin(activity: Activity) : Plugin(activity) {
  @Command
  fun follow(invoke: Invoke) {
    NativeEngine.follow(invoke.parseArgs(FollowArgs::class.java).orders)
    invoke.resolve()
  }

  @Command
  fun show(invoke: Invoke) {
    val shown = invoke.parseArgs(ShowArgs::class.java)
    NativeEngine.show(
      NowPlaying(shown.playing, shown.speed, milliseconds(shown.duration), milliseconds(shown.seconds)),
    )
    invoke.resolve()
  }

  @Command
  fun clear(invoke: Invoke) {
    NativeEngine.show(null)
    invoke.resolve()
  }

  @Command
  fun release(invoke: Invoke) {
    NativeEngine.follow(null)
    invoke.resolve()
  }

  @Command
  fun renewPage(invoke: Invoke) {
    NativeEngine.closeWithoutPage()
    invoke.resolve()
  }
}
