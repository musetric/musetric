package com.musetric.client

import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject

private const val BRIDGE_NAME = "MusetricAudio"
private const val CLOCK_NAME = "MusetricClock"
private const val PERMISSION_KEY = "musetric.microphone"
private const val ACCESS_DENIED = "microphone-access-denied"
private const val NANOS_PER_MILLI = 1_000_000.0

private class AudioClock {
  @JavascriptInterface
  fun now(): Double = System.nanoTime() / NANOS_PER_MILLI
}

private class PendingRequest(
  val id: Int,
  val proxy: JavaScriptReplyProxy,
)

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

private fun ports(devices: List<AudioDeviceInfo>, label: (AudioDeviceInfo) -> String?) =
  JSONArray(
    devices.map { device ->
      JSONObject().put("id", device.id.toString()).put("label", label(device))
    },
  )

private class AudioBridge(private val activity: AppCompatActivity) :
  WebViewCompat.WebMessageListener {
  private val audioManager = activity.getSystemService(AudioManager::class.java)
  private val mainHandler = Handler(Looper.getMainLooper())
  private val pendingRequests = mutableListOf<PendingRequest>()
  private var deviceProxy: JavaScriptReplyProxy? = null
  private val permission: ActivityResultLauncher<String> =
    activity.activityResultRegistry.register(
      PERMISSION_KEY,
      ActivityResultContracts.RequestPermission(),
    ) { granted ->
      onPermission(granted)
    }

  private val deviceCallback =
    object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
        notifyDevices()
      }

      override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
        notifyDevices()
      }
    }

  init {
    audioManager.registerAudioDeviceCallback(deviceCallback, mainHandler)
    activity.lifecycle.addObserver(
      object : DefaultLifecycleObserver {
        override fun onDestroy(owner: LifecycleOwner) {
          audioManager.unregisterAudioDeviceCallback(deviceCallback)
          permission.unregister()
        }
      },
    )
  }

  override fun onPostMessage(
    view: WebView,
    message: WebMessageCompat,
    sourceOrigin: Uri,
    isMainFrame: Boolean,
    replyProxy: JavaScriptReplyProxy,
  ) {
    val data = message.data
    if (!isMainFrame || message.type != WebMessageCompat.TYPE_STRING || data == null) {
      return
    }
    val command = JSONObject(data)
    val id = command.getInt("id")
    deviceProxy = replyProxy
    when (command.getString("type")) {
      "devices" -> reply(replyProxy, id, devices())
      "access" -> reply(replyProxy, id, JSONObject().put("granted", hasAccess()))
      "volume" -> reply(replyProxy, id, musicVolume())
      "setVolume" -> {
        setMusicVolume(command.getDouble("volume"))
        reply(replyProxy, id, musicVolume())
      }
      "prepareNativeInput" -> requestAccess(PendingRequest(id, replyProxy))
      "openSettings" -> {
        showAppSettings(activity)
        reply(replyProxy, id, JSONObject())
      }
      else -> fail(replyProxy, id, "unknown-command")
    }
  }

  private fun hasAccess() =
    ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) ==
      PackageManager.PERMISSION_GRANTED

  private fun requestAccess(pending: PendingRequest) {
    if (hasAccess()) {
      reply(pending.proxy, pending.id, nativeInput())
      return
    }
    pendingRequests.add(pending)
    if (pendingRequests.size == 1) {
      permission.launch(Manifest.permission.RECORD_AUDIO)
    }
  }

  private fun onPermission(granted: Boolean) {
    val requests = pendingRequests.toList()
    pendingRequests.clear()
    for (pending in requests) {
      if (granted) {
        reply(pending.proxy, pending.id, nativeInput())
      } else {
        fail(pending.proxy, pending.id, ACCESS_DENIED)
      }
    }
  }

  private fun nativeInput(): JSONObject {
    val builtIn = inputs().filter { it.type == AudioDeviceInfo.TYPE_BUILTIN_MIC }
    return JSONObject()
      .put("model", Build.MODEL)
      .put("builtInIds", JSONArray(builtIn.map { it.id.toString() }))
  }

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

  private fun devices(): JSONObject {
    val inputs = inputs()
    val outputs = outputs()
    return JSONObject()
      .put("inputs", ports(inputs, ::inputLabel))
      .put("outputs", ports(outputs, ::outputLabel))
      .put("defaultInput", defaultInput(inputs)?.id?.toString())
      .put("defaultOutput", defaultOutput(outputs)?.id?.toString())
  }

  private fun notifyDevices() {
    deviceProxy?.postMessage(JSONObject().put("type", "devicechange").toString())
  }

  private fun musicVolume(): JSONObject {
    val steps = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
    return JSONObject()
      .put("volume", audioManager.getStreamVolume(AudioManager.STREAM_MUSIC).toDouble() / steps)
      .put("steps", steps)
  }

  private fun setMusicVolume(volume: Double) {
    val steps = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
    audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, Math.round(volume * steps).toInt(), 0)
  }

  private fun reply(proxy: JavaScriptReplyProxy, id: Int, result: JSONObject) {
    proxy.postMessage(JSONObject().put("id", id).put("result", result).toString())
  }

  private fun fail(proxy: JavaScriptReplyProxy, id: Int, error: String) {
    proxy.postMessage(JSONObject().put("id", id).put("error", error).toString())
  }
}

internal fun attachAudio(activity: AppCompatActivity, webView: WebView) {
  webView.addJavascriptInterface(AudioClock(), CLOCK_NAME)
  if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
    WebViewCompat.addWebMessageListener(webView, BRIDGE_NAME, setOf("*"), AudioBridge(activity))
  }
}
