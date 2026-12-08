package com.musetric.client

import android.app.Activity
import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class OutputKindArgs {
  var deviceId: Int = 0
}

private fun kindOf(type: Int): String =
  when (type) {
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER_SAFE,
    AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "speaker"
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
    AudioDeviceInfo.TYPE_WIRED_HEADSET -> "wired"
    AudioDeviceInfo.TYPE_USB_HEADSET,
    AudioDeviceInfo.TYPE_USB_DEVICE,
    AudioDeviceInfo.TYPE_USB_ACCESSORY -> "usb"
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
    AudioDeviceInfo.TYPE_BLE_HEADSET,
    AudioDeviceInfo.TYPE_BLE_SPEAKER -> "bluetooth"
    AudioDeviceInfo.TYPE_HDMI,
    AudioDeviceInfo.TYPE_HDMI_ARC,
    AudioDeviceInfo.TYPE_HDMI_EARC -> "hdmi"
    else -> "other"
  }

@TauriPlugin
class AudioRoutePlugin(activity: Activity) : Plugin(activity) {
  private val audioManager = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager

  @Command
  fun outputKind(invoke: Invoke) {
    val args = invoke.parseArgs(OutputKindArgs::class.java)
    val outputs = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
    val answer = JSObject()
    outputs.find { it.id == args.deviceId }?.let { answer.put("kind", kindOf(it.type)) }
    invoke.resolve(answer)
  }
}
