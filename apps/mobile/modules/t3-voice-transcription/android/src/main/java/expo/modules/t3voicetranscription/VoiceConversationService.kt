package expo.modules.t3voicetranscription

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.os.ResultReceiver
import android.util.Log

/** Keeps WebRTC's existing microphone available while the call's activity is backgrounded. */
class VoiceConversationService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  @Suppress("TooGenericExceptionCaught") // Promotion may race losing foreground eligibility.
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    @Suppress("DEPRECATION")
    val receiver = intent?.getParcelableExtra<ResultReceiver>(RECEIVER)
    if (receiver == null) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    try {
      val title = intent.getStringExtra(TITLE) ?: applicationInfo.loadLabel(packageManager)
      val notification = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
          NotificationChannel(CHANNEL, title, NotificationManager.IMPORTANCE_LOW)
        )
        Notification.Builder(this, CHANNEL)
      } else {
        @Suppress("DEPRECATION")
        Notification.Builder(this)
      }
      packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
        notification.setContentIntent(
          PendingIntent.getActivity(
            this,
            0,
            launch,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
          )
        )
      }
      startForeground(
        NOTIFICATION_ID,
        notification
          .setSmallIcon(android.R.drawable.ic_btn_speak_now)
          .setContentTitle(title)
          .setContentText(intent.getStringExtra(TEXT))
          .setCategory(Notification.CATEGORY_CALL)
          .setOngoing(true)
          .build()
      )
      receiver.send(READY, null)
    } catch (error: RuntimeException) {
      Log.w("VoiceConversationService", "Microphone foreground service denied", error)
      receiver.send(FAILED, null)
      stopSelf(startId)
    }
    return START_NOT_STICKY
  }

  companion object {
    const val RECEIVER = "receiver"
    const val TITLE = "title"
    const val TEXT = "text"
    const val READY = 1
    private const val FAILED = 0
    private const val CHANNEL = "t3_voice_conversation"
    private const val NOTIFICATION_ID = 0x743376
  }
}
