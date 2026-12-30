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
private const val ACCESS_KEY = "musetric.microphone.access"
private const val REFUSED = "refused"

@InvokeArg
class OutputArgs {
  var deviceId: Int = 0
}

@InvokeArg
class WatchArgs {
  lateinit var onChange: Channel
}

@InvokeArg
class OutputVolumeArgs {
  var volume: Double = 0.0
}

@TauriPlugin
class EnginePlugin(activity: Activity) : Plugin(activity) {
  private var host = activity as AppCompatActivity
  private val audioManager = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val devices = AudioDevices(audioManager)
  private val mainHandler = Handler(Looper.getMainLooper())
  private val losses = OutputLosses(activity.applicationContext, devices)
  private val volume = OutputVolume(activity.applicationContext, audioManager)
  private val waitingForAccess = mutableListOf<Invoke>()
  private val accessAnswers = activity.getSharedPreferences(ACCESS_KEY, Context.MODE_PRIVATE)
  private var changes: Channel? = null
  private var permission = askThrough(host)

  private val deviceCallback =
    object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
        losses.meetAdded(addedDevices.filter { it.isSink }.map { it.id }.toSet())
        changes?.send(JSObject())
        volume.meetDevices()
      }

      override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
        losses.meetRemoved()
        changes?.send(JSObject())
        volume.meetDevices()
      }
    }

  init {
    audioManager.registerAudioDeviceCallback(deviceCallback, mainHandler)
    losses.follow()
    volume.follow()
  }

  override fun onResume(activity: AppCompatActivity) {
    if (host != activity) {
      host = activity
      permission = askThrough(activity)
    }
  }

  override fun onDestroy(activity: AppCompatActivity) {
    permission.unregister()
    if (activity.isChangingConfigurations) {
      return
    }
    audioManager.unregisterAudioDeviceCallback(deviceCallback)
    losses.release()
    volume.release()
  }

  @Command
  fun audioDevices(invoke: Invoke) {
    invoke.resolve(devices.listed())
  }

  @Command
  fun watchDevices(invoke: Invoke) {
    changes = invoke.parseArgs(WatchArgs::class.java).onChange
    invoke.resolve()
  }

  @Command
  fun microphoneAccess(invoke: Invoke) {
    invoke.resolveObject(access())
  }

  @Command
  fun askMicrophone(invoke: Invoke) {
    if (hasAccess()) {
      invoke.resolveObject(access())
      return
    }
    waitingForAccess.add(invoke)
    if (waitingForAccess.size == 1) {
      host.runOnUiThread { permission.launch(Manifest.permission.RECORD_AUDIO) }
    }
  }

  @Command
  fun prepareInput(invoke: Invoke) {
    if (hasAccess()) {
      invoke.resolve(devices.phone())
    } else {
      invoke.reject(ACCESS_DENIED)
    }
  }

  @Command
  fun openMicrophoneSettings(invoke: Invoke) {
    accessAnswers.edit().remove(REFUSED).apply()
    host.runOnUiThread {
      host.startActivity(
        Intent(
          Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
          Uri.fromParts("package", host.packageName, null),
        ),
      )
    }
    invoke.resolve()
  }

  @Command
  fun setOutputVolume(invoke: Invoke) {
    invoke.resolve(volume.set(invoke.parseArgs(OutputVolumeArgs::class.java).volume))
  }

  @Command
  fun watchOutputVolume(invoke: Invoke) {
    volume.watchByPage(invoke.parseArgs(WatchArgs::class.java).onChange)
    invoke.resolve()
  }

  @Command
  fun followOutputVolume(invoke: Invoke) {
    volume.followByEngine(invoke.parseArgs(WatchArgs::class.java).onChange)
    invoke.resolve()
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

  private fun askThrough(activity: AppCompatActivity): ActivityResultLauncher<String> =
    activity.activityResultRegistry.register(
      PERMISSION_KEY,
      ActivityResultContracts.RequestPermission(),
    ) { granted ->
      answerAccess(granted)
    }

  private fun hasAccess() =
    ContextCompat.checkSelfPermission(host, Manifest.permission.RECORD_AUDIO) ==
      PackageManager.PERMISSION_GRANTED

  private fun access(): String {
    if (hasAccess()) {
      accessAnswers.edit().remove(REFUSED).apply()
      return "allowed"
    }
    return if (accessAnswers.getBoolean(REFUSED, false)) "blocked" else "unasked"
  }

  private fun answerAccess(granted: Boolean) {
    if (!granted) {
      accessAnswers.edit().putBoolean(REFUSED, true).apply()
    }
    val waiting = waitingForAccess.toList()
    waitingForAccess.clear()
    val answer = access()
    for (invoke in waiting) {
      invoke.resolveObject(answer)
    }
  }
}
