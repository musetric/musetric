package com.musetric.client

import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject

private fun inputLabel(device: AudioDeviceInfo): String? =
  when (device.type) {
    AudioDeviceInfo.TYPE_BUILTIN_MIC -> builtInLabel(device)
    AudioDeviceInfo.TYPE_WIRED_HEADSET -> "Wired headset"
    AudioDeviceInfo.TYPE_USB_HEADSET -> "${device.productName} (USB headset)"
    AudioDeviceInfo.TYPE_USB_DEVICE,
    AudioDeviceInfo.TYPE_USB_ACCESSORY -> "${device.productName} (USB)"
    else -> null
  }

private fun builtInLabel(device: AudioDeviceInfo): String {
  val address = device.address
  return if (address.isBlank()) "Built-in microphone" else "Built-in microphone ($address)"
}

private fun inputPriority(type: Int): Int =
  when (type) {
    AudioDeviceInfo.TYPE_USB_DEVICE,
    AudioDeviceInfo.TYPE_USB_ACCESSORY,
    AudioDeviceInfo.TYPE_USB_HEADSET -> 0
    AudioDeviceInfo.TYPE_WIRED_HEADSET -> 1
    else -> 2
  }

private fun outputLabel(device: AudioDeviceInfo): String? =
  when (device.type) {
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "Speaker"
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> "Wired headphones"
    AudioDeviceInfo.TYPE_WIRED_HEADSET -> "Wired headset"
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
    AudioDeviceInfo.TYPE_BLE_HEADSET,
    AudioDeviceInfo.TYPE_BLE_SPEAKER -> "${device.productName} (Bluetooth)"
    AudioDeviceInfo.TYPE_USB_HEADSET -> "${device.productName} (USB headset)"
    AudioDeviceInfo.TYPE_USB_DEVICE,
    AudioDeviceInfo.TYPE_USB_ACCESSORY -> "${device.productName} (USB)"
    AudioDeviceInfo.TYPE_HDMI -> "${device.productName} (HDMI)"
    else -> null
  }

private fun outputPriority(type: Int): Int =
  when (type) {
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
    AudioDeviceInfo.TYPE_BLE_HEADSET,
    AudioDeviceInfo.TYPE_BLE_SPEAKER -> 0
    AudioDeviceInfo.TYPE_USB_HEADSET,
    AudioDeviceInfo.TYPE_USB_DEVICE,
    AudioDeviceInfo.TYPE_USB_ACCESSORY -> 1
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
    AudioDeviceInfo.TYPE_WIRED_HEADSET -> 2
    AudioDeviceInfo.TYPE_HDMI -> 3
    else -> 4
  }

private fun outputKind(type: Int): String =
  when (type) {
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER_SAFE,
    AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "speaker"
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
    AudioDeviceInfo.TYPE_WIRED_HEADSET -> "wired"
    AudioDeviceInfo.TYPE_USB_HEADSET -> "usbHeadset"
    AudioDeviceInfo.TYPE_USB_DEVICE -> "usb"
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
    AudioDeviceInfo.TYPE_BLE_HEADSET,
    AudioDeviceInfo.TYPE_BLE_SPEAKER -> "bluetooth"
    AudioDeviceInfo.TYPE_HDMI,
    AudioDeviceInfo.TYPE_HDMI_ARC,
    AudioDeviceInfo.TYPE_HDMI_EARC -> "hdmi"
    else -> "other"
  }

private fun port(device: AudioDeviceInfo, label: String?) =
  JSObject().put("id", device.id.toString()).put("label", label)

internal class AudioDevices(private val audioManager: AudioManager) {
  private fun inputs() =
    audioManager.getDevices(AudioManager.GET_DEVICES_INPUTS).filter { inputLabel(it) != null }

  private fun outputs() =
    audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).filter { outputLabel(it) != null }

  private fun defaultInput(inputs: List<AudioDeviceInfo>): AudioDeviceInfo? =
    inputs.minByOrNull { inputPriority(it.type) }

  private fun defaultOutput(outputs: List<AudioDeviceInfo>): AudioDeviceInfo? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val media = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build()
      val routed = audioManager.getAudioDevicesForAttributes(media).firstOrNull()
      val match =
        routed?.let { target ->
          outputs.find { it.type == target.type && it.address == target.address }
        }
      if (match != null) {
        return match
      }
    }
    return outputs.minByOrNull { outputPriority(it.type) }
  }

  fun listed(): JSObject {
    val inputs = inputs()
    val outputs = outputs()
    return JSObject()
      .put("inputs", JSArray(inputs.map { port(it, inputLabel(it)) }))
      .put(
        "outputs",
        JSArray(outputs.map { port(it, outputLabel(it)).put("outputKind", outputKind(it.type)) }),
      )
      .put("defaultInput", defaultInput(inputs)?.id?.toString())
      .put("defaultOutput", defaultOutput(outputs)?.id?.toString())
  }

  fun phone(): JSObject {
    val builtIn = inputs().filter { it.type == AudioDeviceInfo.TYPE_BUILTIN_MIC }
    return JSObject()
      .put("model", Build.MODEL)
      .put("builtInIds", JSArray(builtIn.map { it.id.toString() }))
  }

  fun kindOf(deviceId: Int): String? =
    audioManager
      .getDevices(AudioManager.GET_DEVICES_OUTPUTS)
      .find { it.id == deviceId }
      ?.let { outputKind(it.type) }
}
