package com.musetric.client

import android.app.Activity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

internal object NativeEngine {
  @Volatile private var interrupts: Channel? = null

  fun follow(channel: Channel?) {
    interrupts = channel
  }

  fun interrupt() {
    interrupts?.send(JSObject())
  }
}

@InvokeArg
class FollowInterruptionsArgs {
  lateinit var interrupts: Channel
}

@TauriPlugin
class InterruptionsPlugin(activity: Activity) : Plugin(activity) {
  @Command
  fun follow(invoke: Invoke) {
    NativeEngine.follow(invoke.parseArgs(FollowInterruptionsArgs::class.java).interrupts)
    invoke.resolve()
  }

  @Command
  fun release(invoke: Invoke) {
    NativeEngine.follow(null)
    invoke.resolve()
  }
}
