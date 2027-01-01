package app.ohmail.calendar

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** A restart and an update drop the alarms: set the active record's again, and redraw the stored widget faces. */
class CalendarRestartReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    val app = context.applicationContext
    CalendarLive.restoreAlarms(app)
    CalendarLive.redrawAdmitted(app)
    MailWidgets.redraw(app)
  }
}
