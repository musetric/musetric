package com.musetric.client

import android.app.Activity
import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.SystemClock
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import org.json.JSONObject

private const val BRIDGE_NAME = "MusetricMedia"
private const val LOG_TAG = "MusetricMedia"
private const val EVENT_NAME = "musetric:media"
private const val CHANNEL_ID = "playback"
private const val COMMAND_ACTION = "com.musetric.client.MEDIA_COMMAND"
private const val COMMAND_EXTRA = "command"
private const val PLAY_COMMAND = "play"
private const val PAUSE_COMMAND = "pause"
private const val SEEK_COMMAND = "seek"
private const val SESSION_ACTIONS =
  PlaybackState.ACTION_PLAY or
    PlaybackState.ACTION_PAUSE or
    PlaybackState.ACTION_PLAY_PAUSE or
    PlaybackState.ACTION_STOP or
    PlaybackState.ACTION_SEEK_TO

private data class MediaState(
  val title: String,
  val durationMs: Long,
  val positionMs: Long,
  val playing: Boolean,
  val speed: Float,
) {
  fun following(now: NowPlaying?) =
    if (now == null) {
      copy(playing = false)
    } else {
      copy(
        durationMs = now.durationMs,
        positionMs = now.positionMs,
        playing = now.playing,
        speed = now.speed,
      )
    }
}

internal class MediaSessionBridge(
  private val activity: Activity,
  private val webView: WebView,
  private val followPlaying: (Boolean) -> Unit,
) {
  private var session: MediaSession? = null
  private var shown: MediaState? = null
  private var serviceStarted = false
  private val audioManager = activity.getSystemService(AudioManager::class.java)
  private val notifications = activity.getSystemService(NotificationManager::class.java)
  private val audioFocus =
    AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
          .build(),
      )
      .setOnAudioFocusChangeListener { change ->
        when (change) {
          AudioManager.AUDIOFOCUS_LOSS -> pause("the audio focus was lost")
          AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> pause("the audio focus was lost for a while")
        }
      }
      .build()

  private val commands =
    object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
          stopForGoneOutput()
          return
        }
        when (intent.getStringExtra(COMMAND_EXTRA)) {
          PLAY_COMMAND -> play()
          PAUSE_COMMAND -> pause("the notification's pause")
        }
      }
    }

  init {
    NativeEngine.onShow = { now -> shown?.let { apply(it.following(now)) } }
  }

  @JavascriptInterface
  fun update(json: String) {
    val value = JSONObject(json)
    val state =
      MediaState(
        title = value.getString("title"),
        durationMs = value.getLong("durationMs"),
        positionMs = value.getLong("positionMs"),
        playing = value.getBoolean("playing"),
        speed = value.getDouble("speed").toFloat(),
      )
    activity.runOnUiThread { apply(NativeEngine.now?.let(state::following) ?: state) }
  }

  @JavascriptInterface
  fun clear() {
    activity.runOnUiThread { release() }
  }

  fun release() {
    val current = session ?: return
    session = null
    shown = null
    current.isActive = false
    current.release()
    followPlaying(false)
    audioManager.abandonAudioFocusRequest(audioFocus)
    activity.unregisterReceiver(commands)
    MediaPlaybackService.stop(activity)
    notifications.cancel(MediaPlaybackService.NOTIFICATION_ID)
    serviceStarted = false
  }

  fun startRefusedService() {
    val current = session ?: return
    val state = shown ?: return
    if (!serviceStarted) {
      show(buildNotification(current, state))
    }
  }

  private fun followAudioFocus(playing: Boolean) {
    if (!playing) {
      audioManager.abandonAudioFocusRequest(audioFocus)
      return
    }
    if (!takeAudioFocus()) {
      pause("the audio focus was refused when playing started")
    }
  }

  private fun takeAudioFocus(): Boolean =
    audioManager.requestAudioFocus(audioFocus) != AudioManager.AUDIOFOCUS_REQUEST_FAILED

  private fun apply(state: MediaState) {
    val previous = shown
    shown = state
    if (!state.playing || previous?.playing != true) {
      followAudioFocus(state.playing)
    }
    if (state.playing != previous?.playing) {
      followPlaying(state.playing)
    }
    val current = session ?: createSession()
    if (
      previous == null ||
        state.title != previous.title ||
        state.durationMs != previous.durationMs
    ) {
      current.setMetadata(
        MediaMetadata.Builder()
          .putString(MediaMetadata.METADATA_KEY_TITLE, state.title)
          .putString(MediaMetadata.METADATA_KEY_ARTIST, activity.getString(R.string.app_name))
          .putLong(MediaMetadata.METADATA_KEY_DURATION, state.durationMs)
          .build(),
      )
    }
    current.setPlaybackState(
      PlaybackState.Builder()
        .setActions(SESSION_ACTIONS)
        .setState(
          if (state.playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
          state.positionMs,
          if (state.playing) state.speed else 0f,
          SystemClock.elapsedRealtime(),
        )
        .build(),
    )
    current.isActive = true
    if (previous != null && state.title == previous.title && state.playing == previous.playing) {
      return
    }
    show(buildNotification(current, state))
  }

  private fun show(notification: Notification) {
    if (!serviceStarted && startService(notification)) {
      serviceStarted = true
      return
    }
    notifications.notify(MediaPlaybackService.NOTIFICATION_ID, notification)
  }

  private fun startService(notification: Notification): Boolean =
    try {
      MediaPlaybackService.start(activity, notification)
      true
    } catch (refused: ForegroundServiceStartNotAllowedException) {
      Log.w(LOG_TAG, "The system refused the playback service in the background", refused)
      false
    }

  private fun createSession(): MediaSession {
    createChannel()
    ContextCompat.registerReceiver(
      activity,
      commands,
      IntentFilter(COMMAND_ACTION).apply { addAction(AudioManager.ACTION_AUDIO_BECOMING_NOISY) },
      ContextCompat.RECEIVER_NOT_EXPORTED,
    )
    val created = MediaSession(activity, BRIDGE_NAME)
    created.setCallback(
      object : MediaSession.Callback() {
        override fun onPlay() = play()

        override fun onPause() = pause("the media session's pause")

        override fun onStop() = pause("the media session's stop")

        override fun onSeekTo(pos: Long) = send(SEEK_COMMAND, pos)
      },
    )
    created.setSessionActivity(openActivity())
    session = created
    return created
  }

  private fun play() {
    if (!NativeEngine.open || takeAudioFocus()) {
      send(PLAY_COMMAND)
    }
  }

  private fun pause(reason: String) {
    logPause(reason)
    send(PAUSE_COMMAND)
  }

  private fun logPause(reason: String) = Log.i(LOG_TAG, "Paused: $reason")

  private fun stopForGoneOutput() {
    if (shown?.playing != true) {
      return
    }
    val reason = "the output is becoming noisy"
    if (NativeEngine.open) {
      logPause(reason)
      NativeEngine.loseOutput()
    } else {
      pause(reason)
    }
  }

  private fun send(command: String, positionMs: Long? = null) {
    if (NativeEngine.open) {
      NativeEngine.order(command, positionMs)
    } else {
      emit(command, positionMs)
    }
  }

  private fun emit(action: String, positionMs: Long?) {
    val detail = JSONObject().put("action", action)
    if (positionMs != null) {
      detail.put("positionMs", positionMs)
    }
    val script = "window.dispatchEvent(new CustomEvent('$EVENT_NAME', { detail: $detail }))"
    webView.post { webView.evaluateJavascript(script, null) }
  }

  private fun buildNotification(current: MediaSession, state: MediaState): Notification {
    val command = if (state.playing) PAUSE_COMMAND else PLAY_COMMAND
    val action =
      Notification.Action.Builder(
          if (state.playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
          command,
          commandIntent(command),
        )
        .build()
    return Notification.Builder(activity, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_playback_notification)
      .setContentTitle(state.title)
      .setContentText(activity.getString(R.string.app_name))
      .setContentIntent(openActivity())
      .setOnlyAlertOnce(true)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .addAction(action)
      .setStyle(
        Notification.MediaStyle()
          .setMediaSession(current.sessionToken)
          .setShowActionsInCompactView(0),
      )
      .build()
  }

  private fun createChannel() {
    val channel =
      NotificationChannel(
        CHANNEL_ID,
        activity.getString(R.string.playback_channel),
        NotificationManager.IMPORTANCE_LOW,
      )
    notifications.createNotificationChannel(channel)
  }

  private fun openActivity(): PendingIntent =
    PendingIntent.getActivity(
      activity,
      0,
      Intent(activity, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_IMMUTABLE,
    )

  private fun commandIntent(command: String): PendingIntent =
    PendingIntent.getBroadcast(
      activity,
      command.hashCode(),
      Intent(COMMAND_ACTION).setPackage(activity.packageName).putExtra(COMMAND_EXTRA, command),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
}

internal fun attachMediaSession(
  activity: AppCompatActivity,
  webView: WebView,
  followPlaying: (Boolean) -> Unit,
) {
  val bridge = MediaSessionBridge(activity, webView, followPlaying)
  webView.addJavascriptInterface(bridge, BRIDGE_NAME)
  activity.lifecycle.addObserver(
    object : DefaultLifecycleObserver {
      override fun onResume(owner: LifecycleOwner) {
        bridge.startRefusedService()
      }

      override fun onDestroy(owner: LifecycleOwner) {
        bridge.release()
      }
    },
  )
}
