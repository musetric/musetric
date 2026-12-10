package com.musetric.client

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

private const val PERMISSION_KEY = "musetric.microphone"
private const val ACCESS_DENIED = "microphone-access-denied"

@InvokeArg
class OutputArgs {
  var deviceId: Int = 0
}

@InvokeArg
class WatchDevicesArgs {
  lateinit var onChange: Channel
}

@InvokeArg
class OutputVolumeArgs {
  var volume: Double = 0.0
}

@TauriPlugin
class EnginePlugin(private val activity: Activity) : Plugin(activity) {
  private val audioManager = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val devices = AudioDevices(audioManager)
  private val mainHandler = Handler(Looper.getMainLooper())
  private val losses = OutputLosses(activity, devices)
  private val waitingForAccess = mutableListOf<Invoke>()
  private var changes: Channel? = null
  private val permission: ActivityResultLauncher<String> =
    (activity as AppCompatActivity).activityResultRegistry.register(
      PERMISSION_KEY,
      ActivityResultContracts.RequestPermission(),
    ) { granted ->
      answerAccess(granted)
    }

  private val deviceCallback =
    object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
        losses.meetAdded(addedDevices.filter { it.isSink }.map { it.id }.toSet())
        changes?.send(JSObject())
      }

      override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
        losses.meetRemoved()
        changes?.send(JSObject())
      }
    }

  init {
    audioManager.registerAudioDeviceCallback(deviceCallback, mainHandler)
    losses.follow()
  }

  override fun onDestroy(activity: AppCompatActivity) {
    audioManager.unregisterAudioDeviceCallback(deviceCallback)
    losses.release()
    permission.unregister()
  }

  @Command
  fun audioDevices(invoke: Invoke) {
    invoke.resolve(devices.listed())
  }

  @Command
  fun watchDevices(invoke: Invoke) {
    changes = invoke.parseArgs(WatchDevicesArgs::class.java).onChange
    invoke.resolve()
  }

  @Command
  fun microphoneAccess(invoke: Invoke) {
    invoke.resolveObject(hasAccess())
  }

  @Command
  fun prepareInput(invoke: Invoke) {
    if (hasAccess()) {
      invoke.resolve(devices.phone())
      return
    }
    waitingForAccess.add(invoke)
    if (waitingForAccess.size == 1) {
      activity.runOnUiThread { permission.launch(Manifest.permission.RECORD_AUDIO) }
    }
  }

  @Command
  fun openMicrophoneSettings(invoke: Invoke) {
    activity.runOnUiThread {
      activity.startActivity(
        Intent(
          Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
          Uri.fromParts("package", activity.packageName, null),
        ),
      )
    }
    invoke.resolve()
  }

  @Command
  fun outputVolume(invoke: Invoke) {
    invoke.resolve(musicVolume())
  }

  @Command
  fun setOutputVolume(invoke: Invoke) {
    val volume = invoke.parseArgs(OutputVolumeArgs::class.java).volume
    val steps = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
    audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, Math.round(volume * steps).toInt(), 0)
    invoke.resolve(musicVolume())
  }

  @Command
  fun outputKind(invoke: Invoke) {
    val args = invoke.parseArgs(OutputArgs::class.java)
    val answer = JSObject()
    devices.kindOf(args.deviceId)?.let { answer.put("kind", it) }
    invoke.resolve(answer)
  }

  @Command
  fun outputStays(invoke: Invoke) {
    val args = invoke.parseArgs(OutputArgs::class.java)
    invoke.resolve(JSObject().put("stays", losses.stays(args.deviceId)))
  }

  private fun hasAccess() =
    ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) ==
      PackageManager.PERMISSION_GRANTED

  private fun answerAccess(granted: Boolean) {
    val waiting = waitingForAccess.toList()
    waitingForAccess.clear()
    for (invoke in waiting) {
      if (granted) {
        invoke.resolve(devices.phone())
      } else {
        invoke.reject(ACCESS_DENIED)
      }
    }
  }

  private fun musicVolume(): JSObject {
    val steps = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
    return JSObject()
      .put("volume", audioManager.getStreamVolume(AudioManager.STREAM_MUSIC).toDouble() / steps)
      .put("steps", steps)
  }
}
