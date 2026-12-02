package expo.modules.t3voicetranscription

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ResultReceiver
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3VoiceConversationModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var pending: Promise? = null
  private var owner: Context? = null

  override fun definition() = ModuleDefinition {
    Name("T3VoiceConversation")

    AsyncFunction("start") { title: String, text: String, promise: Promise ->
      val context = requireNotNull(appContext.currentActivity).applicationContext
      check(owner == null) { "A voice conversation is already running." }
      val receiver = object : ResultReceiver(main) {
        override fun onReceiveResult(resultCode: Int, resultData: Bundle?) {
          if (pending !== promise) return
          pending = null
          if (resultCode == VoiceConversationService.READY) {
            promise.resolve(null)
          } else {
            promise.reject("VOICE_SERVICE_FAILED", "Could not start background voice.", null)
          }
        }
      }
      // The app is visible and WebRTC already has microphone permission. A normal
      // start can be cancelled even before onStartCommand promotes the service.
      val intent = Intent(context, VoiceConversationService::class.java)
        .putExtra(VoiceConversationService.RECEIVER, receiver)
        .putExtra(VoiceConversationService.TITLE, title)
        .putExtra(VoiceConversationService.TEXT, text)
      checkNotNull(context.startService(intent))
      owner = context
      pending = promise
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stop") { stop() }.runOnQueue(Queues.MAIN)
    OnDestroy { main.post { stop() } }
  }

  private fun stop() {
    owner?.let { it.stopService(Intent(it, VoiceConversationService::class.java)) }
    owner = null
    pending?.reject("VOICE_SERVICE_STOPPED", "The voice conversation ended.", null)
    pending = null
  }
}
