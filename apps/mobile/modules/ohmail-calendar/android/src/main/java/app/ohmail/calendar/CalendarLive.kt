package app.ohmail.calendar

import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.content.BroadcastReceiver
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.PowerManager
import java.util.UUID

/** The revoked marker remains on disk until a complete replacement is published. Launch retries cleanup from it. */
internal object CalendarLive {
  private var admitted: String? = null
  private var writable: String? = null
  /** The account this process is taking off the phone. */
  private var leaving: String? = null

  private var lockObserverInstalled = false

  fun observeDeviceLock(context: Context) = CalendarStore.locked {
    if (lockObserverInstalled) return@locked
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_USER_PRESENT)
      addAction(Intent.ACTION_CONFIGURATION_CHANGED)
    }
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
          Intent.ACTION_USER_PRESENT, Intent.ACTION_CONFIGURATION_CHANGED -> {
            redrawAdmitted(context)
            MailWidgets.redraw(context)
          }
        }
      }
    }
    val app = context.applicationContext
    if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
    else app.registerReceiver(receiver, filter)
    lockObserverInstalled = true
  }

  fun blockedByDevice(context: Context): Boolean =
    context.getSystemService(PowerManager::class.java)?.isInteractive != true ||
      context.getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false

  fun setAppLock(context: Context, enabled: Boolean): Boolean = CalendarStore.locked {
    if (!WidgetProfiles.setAppLock(context, enabled)) return@locked false
    if (!enabled) return@locked true
    writable = null
    val mail = MailWidgets.clear(context)
    val calendar = clearWidgetContent(context)
    val widgets = CalendarWidgets.redrawAll(context, showTarget = false)
    mail && calendar && widgets
  }

  fun fenceWidgets(context: Context, pairing: String): Boolean = CalendarStore.locked {
    leaving = pairing
    if (admitted == pairing) {
      writable = null
      admitted = null
    }
    val mail = MailWidgets.clearIfOwner(context, pairing)
    val current = CalendarStore.active(context)
    if (current?.generation?.pairing != pairing) return@locked mail
    val calendar = clearWidgetContent(context)
    val widgets = CalendarWidgets.redrawAll(context, showTarget = false)
    mail && calendar && widgets
  }

  private fun alarmContent(snapshot: Snapshot): Snapshot = snapshot.copy(
    days = snapshot.days.map { it.copy(events = emptyList(), more = 0) },
    month = snapshot.month.copy(marked = emptyList(), colours = emptyMap()), toAnswer = 0, summary = null, week = null,
  )

  private fun clearWidgetContent(context: Context): Boolean {
    val hidden = CalendarStore.revokePresentation(context)
    val current = CalendarStore.active(context) ?: return hidden
    val pairing = current.generation.pairing
    val cleared = CalendarStore.write(context, pairing, alarmContent(current.snapshot))
    if (!hidden || !cleared) return CalendarStore.revoke(context) && CalendarStore.forgetSnapshot(context, pairing)
    return true
  }

  fun widgetPresentation(context: Context, proposed: CalendarStore.Generation?): CalendarStore.Active? = CalendarStore.locked {
    if (!WidgetProfiles.previewAllowed(context)) return@locked null
    if (proposed != null) {
      if (proposed.pairing != admitted) return@locked null
      return@locked CalendarStore.read(context, proposed.pairing)?.let { CalendarStore.Active(proposed, it) }
    }
    CalendarStore.presentation(context)
  }

  fun widgetTarget(context: Context): CalendarStore.Active? = CalendarStore.locked {
    if (!WidgetProfiles.previewAllowed(context)) null
    else CalendarStore.presentation(context)?.takeIf { it.generation.pairing == admitted }
  }

  fun told(context: Context, instance: String?): Boolean = CalendarStore.locked {
    admitted = null
    observeDeviceLock(context)
    writable = null
    if (!LiveInstanceGate.isInstance(instance)) {
      val mail = MailWidgets.clear(context)
      return@locked clean(context) && mail
    }
    if (blockedByDevice(context)) return@locked false
    if (!MailWidgets.clearIfForeign(context, instance)) return@locked false
    val current = CalendarStore.active(context)
    if (current != null && current.generation.pairing == instance) {
      val restored = CalendarAlarms.arm(context, current.generation, current.snapshot.alerts, CalendarStore.rung(context, current.generation.pairing)) &&
        CalendarWidgets.redrawAll(context)
      if (!restored) {
        clean(context)
        return@locked false
      }
    } else if (!clean(context)) return@locked false
    admitted = instance
    leaving = null
    observeDeviceLock(context)
    MailWidgets.redraw(context)
    true
  }

  /** A restart and an update of the app drop every alarm. Set those of the active record again; without one, none stays. */
  fun restoreAlarms(context: Context) = CalendarStore.locked {
    if (admitted != null) return@locked
    val current = CalendarStore.active(context)
    val restored = current != null &&
      CalendarAlarms.arm(context, current.generation, current.snapshot.alerts, CalendarStore.rung(context, current.generation.pairing))
    if (!restored) CalendarAlarms.cancelAll(context)
  }

  fun allows(pairing: String): Boolean = CalendarStore.locked { admitted == pairing }

  /**
   * Whether an alarm set for `pairing` may ring. The system ends the app in the background, and the alarm then
   * starts a process no page has told who is signed in. The active record decides there: signing out revokes it.
   */
  fun mayRing(pairing: String): Boolean =
    CalendarStore.locked { pairing != leaving && (admitted == null || admitted == pairing) }

  fun redrawAdmitted(context: Context) = CalendarStore.locked {
    CalendarWidgets.redrawAll(context)
  }

  fun forget(context: Context, pairing: String): Boolean = CalendarStore.locked {
    val mail = if (admitted == pairing || admitted == null) MailWidgets.clear(context) else true
    if (admitted == pairing) {
      admitted = null
      writable = null
    }
    val current = CalendarStore.generation(context)
    val erased = if (current != null && current.pairing != pairing) CalendarStore.forgetPairing(context, pairing)
      else clean(context)
    mail && erased
  }

  fun clear(context: Context, pairing: String, publication: String): Boolean = CalendarStore.locked {
    if (admitted != pairing) return@locked false
    // A locked phone takes no new record, so the one it has keeps ringing; the page asks again at its next minute.
    if (blockedByDevice(context)) return@locked false
    writable = null
    if (!clean(context, pairing)) return@locked false
    writable = publication
    true
  }

  private fun clean(context: Context, keepRung: String? = null): Boolean {
    val revoked = CalendarStore.revoke(context)
    val alarms = CalendarAlarms.cancelAll(context)
    val notices = closeShown(context)
    val widgets = CalendarWidgets.redrawAll(context, showTarget = false)
    val erased = if (keepRung == null) CalendarStore.forgetAllBut(context, null)
      else CalendarStore.forgetSnapshot(context, keepRung)
    return revoked && alarms && notices && widgets && erased
  }

  fun keep(context: Context, pairing: String, snapshot: Snapshot, publication: String?): Boolean = CalendarStore.locked {
    if (admitted != pairing || publication == null || writable != publication) return@locked false
    if (blockedByDevice(context)) return@locked false
    writable = null
    val generation = CalendarStore.Generation(pairing, UUID.randomUUID().toString())
    val published = try {
      val showWidget = !WidgetProfiles.appLockEnabled(context)
      val kept = if (showWidget) snapshot else alarmContent(snapshot)
      CalendarStore.write(context, pairing, kept) &&
        CalendarWidgets.redrawAll(context, proposed = generation) &&
        CalendarAlarms.arm(context, generation, snapshot.alerts, CalendarStore.rung(context, pairing)) &&
        CalendarStore.activate(context, generation, showWidget)
    } catch (e: Exception) {
      false
    }
    if (!published) clean(context, pairing)
    published
  }

  private fun closeShown(context: Context): Boolean = try {
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager == null) false else {
      val shown = manager.activeNotifications.map {
        Triple(if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) it.notification.channelId else null, it.tag, it.id)
      }
      for ((tag, id) in CalendarClear.closing(shown, CalendarAlertPoster.CHANNEL_ID, null)) manager.cancel(tag, id)
      CalendarClear.closing(manager.activeNotifications.map {
        Triple(if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) it.notification.channelId else null, it.tag, it.id)
      }, CalendarAlertPoster.CHANNEL_ID, null).isEmpty()
    }
  } catch (e: Exception) {
    false
  }
}
