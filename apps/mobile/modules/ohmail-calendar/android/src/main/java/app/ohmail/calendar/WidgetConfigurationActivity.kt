package app.ohmail.calendar

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import android.view.View

internal object WidgetProfiles {
  const val ACCOUNT = "widgetAccount"
  const val DETAILS = "widgetDetails"
  private const val PREFS = "widget-accounts"
  private const val IDS = "ids"

  fun appLockEnabled(context: Context): Boolean = try {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("appLock", false)
  } catch (_: Exception) {
    true
  }

  fun setAppLock(context: Context, enabled: Boolean): Boolean =
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("appLock", enabled).commit()

  fun previewAllowed(context: Context) = !appLockEnabled(context) && !CalendarLive.blockedByDevice(context)

  fun set(context: Context, ids: List<String>): Boolean = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    .edit().putString(IDS, ids.filter(LiveInstanceGate::isInstance).distinct().take(32).joinToString("\n")).commit()

  fun ids(context: Context): List<String> = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    .getString(IDS, "").orEmpty().split('\n').filter(LiveInstanceGate::isInstance)

  fun account(options: Bundle, legacyKey: String): String? =
    options.getString(ACCOUNT) ?: if (options.containsKey(ACCOUNT)) null else options.getString(legacyKey)
}

class WidgetConfigurationActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
    val response = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
    setResult(RESULT_CANCELED, response)
    val manager = AppWidgetManager.getInstance(this)
    val provider = manager.getAppWidgetInfo(widgetId)?.provider
    val widgetNamespace = WidgetConfigurationActivity::class.java.name.substringBeforeLast('.') + "."
    if (provider == null || provider.packageName != packageName || !provider.className.startsWith(widgetNamespace)) {
      finish()
      return
    }

    val options = manager.getAppWidgetOptions(widgetId)
    val accounts = WidgetProfiles.ids(this)
    val legacy = if (packageName.startsWith("app.ohmail")) "mailPairing" else "calendarPairing"
    val previous = WidgetProfiles.account(options, legacy)
    val group = RadioGroup(this)
    val choices = mutableMapOf<Int, String?>()
    for ((index, account) in (listOf(null) + accounts).withIndex()) {
      val option = RadioButton(this).apply {
        id = View.generateViewId()
        text = if (account == null) getString(R.string.widget_no_account) else getString(R.string.widget_account_number, index)
      }
      group.addView(option)
      choices[option.id] = account
      if (account == previous) group.check(option.id)
    }
    if (group.checkedRadioButtonId == -1) group.check(group.getChildAt(0).id)
    val details = CheckBox(this).apply {
      setText(R.string.widget_open_mail)
      isChecked = options.getBoolean(WidgetProfiles.DETAILS)
    }
    val content = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      val space = (24 * resources.displayMetrics.density).toInt()
      setPadding(space, space, space, space)
      addView(TextView(this@WidgetConfigurationActivity).apply { setText(R.string.widget_select_account); textSize = 22f })
      addView(group)
      if (provider.className.endsWith("MailWidgetOhbox") || provider.className.endsWith("MailWidgetAnswerLater")) addView(details)
      addView(Button(this@WidgetConfigurationActivity).apply {
        setText(android.R.string.ok)
        setOnClickListener {
          manager.updateAppWidgetOptions(widgetId, Bundle().apply {
            putString(WidgetProfiles.ACCOUNT, choices[group.checkedRadioButtonId] ?: "")
            putBoolean(WidgetProfiles.DETAILS, details.isChecked)
          })
          CalendarLive.redrawAdmitted(this@WidgetConfigurationActivity)
          MailWidgets.redraw(this@WidgetConfigurationActivity)
          setResult(RESULT_OK, response)
          finish()
        }
      })
    }
    setContentView(ScrollView(this).apply { addView(content) })
  }
}
