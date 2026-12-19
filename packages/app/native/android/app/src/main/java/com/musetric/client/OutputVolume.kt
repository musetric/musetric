package com.musetric.client

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.os.Handler
import android.os.HandlerThread
import androidx.core.content.ContextCompat
import app.tauri.plugin.Channel
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject

private const val VOLUME_CHANGED = "android.media.VOLUME_CHANGED_ACTION"
private const val STREAM_TYPE = "android.media.EXTRA_VOLUME_STREAM_TYPE"
private const val MUSIC = AudioManager.STREAM_MUSIC

internal class OutputVolume(
  private val activity: Activity,
  private val audioManager: AudioManager,
) {
  private val thread = HandlerThread("musetric-volume").apply { start() }
  private val handler = Handler(thread.looper)
  @Volatile private var page: Channel? = null
  @Volatile private var engine: Channel? = null

  private val changes =
    object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        if (intent.getIntExtra(STREAM_TYPE, -1) == MUSIC) {
          tell(System.nanoTime())
        }
      }
    }

  fun follow() {
    ContextCompat.registerReceiver(
      activity,
      changes,
      IntentFilter(VOLUME_CHANGED),
      null,
      handler,
      ContextCompat.RECEIVER_NOT_EXPORTED,
    )
  }

  fun release() {
    activity.unregisterReceiver(changes)
    thread.quitSafely()
  }

  fun watchByPage(channel: Channel) {
    page = channel
    handler.post { channel.send(read(System.nanoTime())) }
  }

  fun followByEngine(channel: Channel) {
    engine = channel
    handler.post { channel.send(read(System.nanoTime())) }
  }

  fun meetDevices() {
    handler.post { tell(System.nanoTime()) }
  }

  fun current(): JSObject {
    val steps = audioManager.getStreamMaxVolume(MUSIC)
    return JSObject()
      .put("volume", audioManager.getStreamVolume(MUSIC).toDouble() / steps)
      .put("steps", steps)
  }

  fun set(volume: Double): JSObject {
    val steps = audioManager.getStreamMaxVolume(MUSIC)
    audioManager.setStreamVolume(MUSIC, Math.round(volume * steps).toInt(), 0)
    return current()
  }

  private fun tell(nanos: Long) {
    val told = read(nanos)
    page?.send(told)
    engine?.send(told)
  }

  private fun read(nanos: Long): JSObject {
    val index = audioManager.getStreamVolume(MUSIC)
    val levels = JSArray()
    for (device in audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
      val decibels =
        try {
          audioManager.getStreamVolumeDb(MUSIC, index, device.type)
        } catch (_: IllegalArgumentException) {
          continue
        }
      if (decibels.isNaN() || decibels == Float.POSITIVE_INFINITY) {
        continue
      }
      val gain = Math.pow(10.0, decibels.toDouble() / 20.0)
      levels.put(JSObject().put("deviceId", device.id).put("gain", gain))
    }
    return current().put("nanos", nanos).put("levels", levels)
  }
}
