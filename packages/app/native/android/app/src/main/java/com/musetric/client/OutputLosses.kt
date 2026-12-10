package com.musetric.client

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.os.SystemClock
import androidx.core.content.ContextCompat

private const val NOISY_MS = 3000L
private const val JUST_NOW_MS = 1000L

private fun now() = SystemClock.elapsedRealtime()

internal class OutputLosses(
  private val activity: Activity,
  private val devices: AudioDevices,
) {
  private var noisyUntil = 0L
  private var addedIds = emptySet<Int>()
  private var addedUntil = 0L
  private var leftId: Int? = null
  private var leftUntil = 0L

  private val noisy =
    object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        noisyUntil = now() + NOISY_MS
      }
    }

  fun follow() {
    ContextCompat.registerReceiver(
      activity,
      noisy,
      IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
      ContextCompat.RECEIVER_NOT_EXPORTED,
    )
  }

  fun release() = activity.unregisterReceiver(noisy)

  fun stays(deviceId: Int): Boolean {
    val goes = now() < noisyUntil || devices.kindOf(deviceId) == null
    noisyUntil = 0L
    val stays = !goes || justAddedOther(deviceId)
    leftId = deviceId.takeIf { stays }
    leftUntil = now() + JUST_NOW_MS
    return stays
  }

  fun meetAdded(outputIds: Set<Int>) {
    if (outputIds.isNotEmpty()) {
      addedIds = outputIds
      addedUntil = now() + JUST_NOW_MS
    }
  }

  fun meetRemoved() {
    val left = leftId ?: return
    if (devices.kindOf(left) != null) {
      return
    }
    leftId = null
    if (now() < leftUntil && !justAddedOther(left)) {
      NativeEngine.loseOutput()
    }
  }

  private fun justAddedOther(deviceId: Int) =
    now() < addedUntil && addedIds.any { it != deviceId }
}
