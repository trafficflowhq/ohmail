package app.ohmail.calendar

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.BroadcastReceiver
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WidgetLocaleReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_LOCALE_CHANGED) return
    CalendarLive.redrawAdmitted(context)
    MailWidgets.redraw(context)
  }
}

class OhmailCalendarModule : Module() {
  private var authentication: Promise? = null
  private val credentialRequest = 8231

  private val context: Context?
    get() = appContext.reactContext?.applicationContext

  override fun definition() = ModuleDefinition {
    Name("OhmailCalendar")
    OnCreate { context?.let(CalendarLive::observeDeviceLock) }

    Function("widgetLaunchUrl") { appContext.currentActivity?.intent?.dataString }

    Function("widgetAppLockEnabled") {
      context?.let { WidgetProfiles.appLockEnabled(it) } ?: true
    }

    AsyncFunction("setWidgetAppLock") { enabled: Boolean ->
      context?.let { CalendarLive.setAppLock(it, enabled) } ?: false
    }

    AsyncFunction("authenticateWidgetAppLock") { reason: String, promise: Promise ->
      val activity = appContext.currentActivity
      val keyguard = activity?.getSystemService(KeyguardManager::class.java)
      @Suppress("DEPRECATION")
      val challenge = keyguard?.createConfirmDeviceCredentialIntent(reason, null)
      if (activity == null || challenge == null || authentication != null) {
        promise.resolve(false)
      } else {
        authentication = promise
        try {
          @Suppress("DEPRECATION")
          activity.startActivityForResult(challenge, credentialRequest)
        } catch (_: RuntimeException) {
          authentication = null
          promise.resolve(false)
        }
      }
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { _, result ->
      if (result.requestCode == credentialRequest) {
        val pending = authentication
        authentication = null
        pending?.resolve(result.resultCode == Activity.RESULT_OK)
      }
    }

    AsyncFunction("fenceWidgets") { instance: String ->
      context?.let { CalendarLive.fenceWidgets(it, instance) } ?: false
    }

    AsyncFunction("keep") { pairing: String, record: String, publication: String? ->
      val ctx = context ?: return@AsyncFunction false
      val snapshot = CalendarSnapshot.read(record) ?: return@AsyncFunction false
      CalendarLive.keep(ctx, pairing, snapshot, publication)
    }

    AsyncFunction("setWidgetAccounts") { ids: List<String> ->
      val ctx = context ?: return@AsyncFunction false
      if (!WidgetProfiles.set(ctx, ids)) return@AsyncFunction false
      CalendarLive.redrawAdmitted(ctx)
      MailWidgets.redraw(ctx)
      true
    }

    AsyncFunction("mailDetailsWanted") { instance: String ->
      context?.let { MailWidgets.detailsWanted(it, instance) } ?: false
    }

    AsyncFunction("keepMail") { instance: String, record: String? ->
      context?.let { MailWidgets.keep(it, instance, record) } ?: false
    }

    Function("mailTarget") { instance: String, generation: String, action: String ->
      context?.let { MailWidgets.target(it, instance, generation, action) }
    }

    Function("recordPath") { pairing: String ->
      context?.let { CalendarStore.recordPath(it, pairing) } ?: ""
    }

    AsyncFunction("setLive") { instance: String? ->
      context?.let { CalendarLive.told(it, instance) } ?: false
    }

    AsyncFunction("clear") { instance: String, publication: String ->
      context?.let { CalendarLive.clear(it, instance, publication) } ?: false
    }

    AsyncFunction("forget") { instance: String ->
      context?.let { CalendarLive.forget(it, instance) } ?: false
    }

    Function("dayTarget") { pairing: String, selection: String ->
      val active = context?.let { CalendarLive.widgetTarget(it) } ?: return@Function null
      if (active.generation.pairing != pairing || active.generation.id != selection.substringBefore('/')) return@Function null
      val action = selection.substringAfter('/', "")
      when {
        action == "invitations" && active.snapshot.toAnswer > 0 -> action
        Regex("d[0-9]{4}-[0-9]{2}-[0-9]{2}").matches(action) -> action.drop(1)
        Regex("m[0-9]{4}-[0-9]{2}-01").matches(action) -> action
        else -> null
      }
    }

    Function("target") { pairing: String, generation: String ->
      val parts = generation.split('/')
      if (parts.getOrNull(1) == "r") return@Function context?.let { reminderTarget(it, pairing, parts) }
      val active = context?.let { CalendarLive.widgetTarget(it) } ?: return@Function null
      if (active.generation.pairing != pairing || active.generation.id != generation.substringBefore('/')) return@Function null
      val selection = generation.substringAfter('/', "")
      val index = selection.drop(1).toIntOrNull()
      val event = (if (index == null) CalendarSnapshot.widgetOccurrence(active.snapshot)
        else active.snapshot.days.flatMap { it.events }.getOrNull(index)) ?: return@Function null
      if (event.label.word == "busy" || (event.endMs ?: event.startMs) < System.currentTimeMillis()) return@Function null
      mapOf("event" to event.eventId, "startMs" to event.startMs.toDouble())
    }
  }

  private fun reminderTarget(context: Context, pairing: String, parts: List<String>): Map<String, Any?>? = CalendarStore.locked {
    if (parts.size != 4 || parts[0] != widgetAccountTag(pairing) ||
      !CalendarLive.allows(pairing) || !WidgetProfiles.previewAllowed(context)) return@locked null
    val start = parts[3].toLongOrNull() ?: return@locked null
    val active = CalendarStore.active(context)
    if (active != null && active.generation.pairing != pairing) return@locked null
    val snapshot = active?.snapshot ?: return@locked mapOf("event" to null, "startMs" to start.toDouble())
    fun matches(event: String, startMs: Long) = startMs == start && reminderTag(pairing, event, start) == parts[2]
    val day = snapshot.days.flatMap { it.events }.firstOrNull { matches(it.eventId, it.startMs) }
    val alert = snapshot.alerts.firstOrNull { matches(it.eventId, it.startMs) }
    val event = if (day?.label?.word == "busy" || alert?.label?.word == "busy") null else day?.eventId ?: alert?.eventId
    mapOf("event" to event, "startMs" to start.toDouble())
  }
}
