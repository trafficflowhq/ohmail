package app.ohmail.calendar

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Redraw stored widget faces after restart or update. Alarm recovery belongs to the app. */
class CalendarRestartReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    val app = context.applicationContext
    CalendarLive.cancelBeforeAdmission(app)
    CalendarLive.redrawAdmitted(app)
    MailWidgets.redraw(app)
  }
}
