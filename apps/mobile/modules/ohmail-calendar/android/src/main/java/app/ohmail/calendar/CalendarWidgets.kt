package app.ohmail.calendar

import android.app.PendingIntent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Color
import android.content.res.Configuration
import android.content.res.Resources
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.appwidget.AppWidgetProviderInfo
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

internal fun widgetAccountTag(value: String): String =
  MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") { "%02x".format(it) }

internal fun reminderTag(pairing: String, event: String, start: Long) = widgetAccountTag("$pairing/$event/$start")

internal fun widgetContext(context: Context): Context {
  val system = Resources.getSystem().configuration
  val overrides = Configuration().apply {
    setLocales(system.locales)
    uiMode = system.uiMode and Configuration.UI_MODE_NIGHT_MASK
  }
  return context.createConfigurationContext(overrides)
}

abstract class CalendarWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    CalendarLive.redrawAdmitted(context)
  }

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
    CalendarLive.redrawAdmitted(context)
  }
}

class CalendarWidgetNext : CalendarWidget()
class CalendarWidgetMonth : CalendarWidget()
class CalendarWidgetToday : CalendarWidget()
class CalendarWidgetWeek : CalendarWidget()

internal object CalendarWidgets {
  fun redrawAll(
    context: Context, showTarget: Boolean = true, proposed: CalendarStore.Generation? = null,
  ): Boolean = CalendarStore.locked {
    val manager = AppWidgetManager.getInstance(context) ?: return@locked false
    val current = if (showTarget) CalendarLive.widgetPresentation(context, proposed) else null
    val now = System.currentTimeMillis()
    var success = true
    for (provider in listOf(CalendarWidgetNext::class.java, CalendarWidgetMonth::class.java,
      CalendarWidgetToday::class.java, CalendarWidgetWeek::class.java)) {
      try {
        for (id in manager.getAppWidgetIds(ComponentName(context, provider))) {
          val options = manager.getAppWidgetOptions(id)
          val category = options.getInt(AppWidgetManager.OPTION_APPWIDGET_HOST_CATEGORY)
          val pairing = current?.generation?.pairing
          val bound = WidgetProfiles.account(options, BINDING)
          val configured = bound != null && bound in WidgetProfiles.ids(context)
          val allowed = category == AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN &&
            pairing != null && bound == pairing && pairing in WidgetProfiles.ids(context)
          val record = if (allowed) current?.snapshot else null
          val words = widgetContext(context)
          val zone = WidgetModel.zoneOf(record, java.util.TimeZone.getDefault())
          val locale = words.resources.configuration.locales[0]
          val generation = if (allowed) current?.generation?.id else null
          val view = widgetViews(options) { width, height ->
            val tap = Taps(context, generation, record, now)
            when {
              provider == CalendarWidgetNext::class.java && width < 100 ->
                compactNext(words, record, now, zone, locale, tap, minOf(width, height))
              !configured -> disconnected(words, tap, height)
              provider == CalendarWidgetMonth::class.java -> month(words, record, now, zone, locale, tap, height, width)
              provider == CalendarWidgetToday::class.java && height < 145 -> shortToday(words, record, now, zone, locale, tap, height, width)
              provider == CalendarWidgetToday::class.java -> today(words, record, now, zone, locale, tap, height, width)
              provider == CalendarWidgetWeek::class.java -> week(words, record, now, zone, locale, tap, height, width)
              else -> next(words, record, now, zone, locale, tap, height, width)
            }
          }
          manager.updateAppWidget(id, view)
        }
      } catch (e: Exception) {
        success = false
      }
    }
    success
  }

  private const val BINDING = "calendarPairing"

  private fun disconnected(context: Context, tap: Taps, height: Int) = RemoteViews(context.packageName, R.layout.ohcal_widget_disconnected).apply {
    drawWidgetText(R.id.ohcal_disconnected_heading, context, context.getString(R.string.ohcal_widget_no_calendar).trimEnd('.'),
      20f, dotView = R.id.ohcal_disconnected_dot, heading = true)
    drawWidgetLabel(R.id.ohcal_connect, context, context.getString(R.string.ohcal_widget_connect).takeIf { height >= 145 }, R.color.ohcal_widget_sheet)
    setOnClickPendingIntent(R.id.ohcal_disconnected, tap.openApp())
    setOnClickPendingIntent(R.id.ohcal_connect, tap.openApp())
  }

  private fun stamp(now: Long, pattern: String, zone: java.util.TimeZone, locale: Locale) =
    SimpleDateFormat(pattern, locale).apply { timeZone = zone }.format(Date(now))

  /** The day's full spoken name at local noon, prefixed with the localized word for today. */
  private fun dateName(context: Context, day: WidgetModel.Day, today: Boolean, zone: java.util.TimeZone, locale: Locale): String {
    val c = java.util.Calendar.getInstance(zone).apply { clear(); set(day.year, day.month - 1, day.dom, 12, 0) }
    val name = stamp(c.timeInMillis, android.text.format.DateFormat.getBestDateTimePattern(locale, "yMMMMEEEEd"), zone, locale)
    return if (today) context.getString(R.string.ohcal_widget_today) + ", " + name else name
  }

  private fun eventTime(at: Long, zone: java.util.TimeZone, locale: Locale, withDay: Boolean = false): String {
    val pattern = android.text.format.DateFormat.getBestDateTimePattern(locale, "jm")
    // The zone's offset at this instant, so half-hour zones keep their minutes.
    val hour = if (pattern.contains('a') && (at + zone.getOffset(at)) % 3_600_000 == 0L)
      android.text.format.DateFormat.getBestDateTimePattern(locale, "j") else pattern
    return stamp(at, if (withDay) "EEE " + hour else hour, zone, locale)
  }

  private fun label(context: Context, row: WidgetModel.Row?) = row?.widget?.title ?: when (row?.label?.word) {
    "busy" -> context.getString(R.string.ohcal_alert_busy)
    else -> context.getString(R.string.ohcal_alert_event)
  }

  private fun RemoteViews.row(context: Context, ids: List<Int>, row: WidgetModel.Row?, zone: java.util.TimeZone, locale: Locale, tap: Taps) {
    setViewVisibility(ids[0], if (row == null) View.GONE else View.VISIBLE)
    if (row == null) return
    val time = if (row.now) context.getString(R.string.ohcal_widget_now)
      else eventTime(row.startMs, zone, locale, row.dow != null)
    drawWidgetLabel(ids[1], context, time, if (row.now) R.color.ohcal_widget_hot else R.color.ohcal_widget_ink_2,
      font = if (row.now) R.font.hanken_700 else R.font.hanken_400, mark = hue(context, row.widget?.hue))
    drawWidgetLabel(ids[2], context, label(context, row), R.color.ohcal_widget_ink, font = R.font.hanken_600, line = 18f)
    setOnClickPendingIntent(ids[0], tap.event(row))
    val join = ids.getOrNull(3)
    if (join != null) {
      val action = tap.join(row)
      drawWidgetLabel(join, context, context.getString(R.string.ohcal_widget_join).takeIf { action != null },
        R.color.ohcal_widget_sheet)
      setOnClickPendingIntent(join, action)
    }
  }

  private fun hue(context: Context, value: Int?): Int {
    if (value == null) return context.getColor(R.color.ohcal_widget_ink_2)
    val dark = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
      Configuration.UI_MODE_NIGHT_YES
    val lightness = if (dark) 0.76 else 0.60
    val chroma = if (dark) 0.12 else 0.14
    val angle = Math.toRadians(value.toDouble())
    val a = chroma * kotlin.math.cos(angle)
    val b = chroma * kotlin.math.sin(angle)
    // Convert the calendar mark's OKLCH token to the sRGB used by Canvas.
    fun cube(level: Double) = level * level * level
    val l = cube(lightness + 0.3963377774 * a + 0.2158037573 * b)
    val m = cube(lightness - 0.1055613458 * a - 0.0638541728 * b)
    val s = cube(lightness - 0.0894841775 * a - 1.2914855480 * b)
    fun byte(linear: Double): Int {
      val display = if (linear <= 0.0031308) 12.92 * linear else 1.055 * Math.pow(linear, 1.0 / 2.4) - 0.055
      return (display.coerceIn(0.0, 1.0) * 255 + 0.5).toInt()
    }
    return Color.rgb(
      byte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
      byte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
      byte(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s),
    )
  }

  private fun dayLine(context: Context, record: Snapshot?, now: Long, zone: java.util.TimeZone, width: Int): Bitmap {
    val density = context.resources.displayMetrics.density
    val span = width.coerceAtLeast(18).toFloat()
    val bitmap = Bitmap.createBitmap(kotlin.math.ceil(span * density).toInt(), kotlin.math.ceil(16 * density).toInt(),
      Bitmap.Config.ARGB_8888).apply { this.density = context.resources.displayMetrics.densityDpi }
    val canvas = Canvas(bitmap).apply { scale(density, density) }
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    fun position(at: Long): Float {
      val (hour, minute) = WidgetModel.hourMinute(at, record, zone)
      return span * ((hour * 60f + minute - 420f) / 900f).coerceIn(0f, 1f)
    }
    val current = position(now)
    paint.color = context.getColor(R.color.ohcal_widget_line)
    canvas.drawRoundRect(0f, 7f, span, 9f, 2f, 2f, paint)
    paint.color = context.getColor(R.color.ohcal_widget_ink)
    canvas.drawRoundRect(0f, 6f, current, 10f, 2f, 2f, paint)
    val today = WidgetModel.dayOf(now, zone)
    for (day in record?.days.orEmpty()) {
      if (day.year != today.year || day.date.dom != today.dom || day.date.month != today.month) continue
      for (event in day.events) if (!event.allDay) {
        val start = position(event.startMs).coerceAtMost(span - 4f)
        val end = position(event.endMs ?: event.startMs).coerceAtLeast(start + 4f)
        paint.color = hue(context, event.widget?.hue)
        canvas.drawRoundRect(start, 4f, end, 12f, 2f, 2f, paint)
      }
    }
    val centre = current.coerceIn(7f, span - 7f)
    paint.color = context.getColor(R.color.ohcal_widget_sheet)
    canvas.drawCircle(centre, 8f, 9f, paint)
    paint.color = context.getColor(R.color.ohcal_widget_hot)
    canvas.drawCircle(centre, 8f, 7f, paint)
    return bitmap
  }

  private fun compactNext(
    context: Context, record: Snapshot?, now: Long, zone: java.util.TimeZone, locale: Locale, tap: Taps, available: Int,
  ) = RemoteViews(context.packageName, R.layout.ohcal_widget_next_compact).apply {
    val disc = R.id.ohcal_compact_disc
    val diameter = available.coerceAtLeast(1) * (if (record == null) 0.4f else 1f)
    if (Build.VERSION.SDK_INT >= 31) {
      setViewLayoutWidth(disc, diameter, android.util.TypedValue.COMPLEX_UNIT_DIP)
      setViewLayoutHeight(disc, diameter, android.util.TypedValue.COMPLEX_UNIT_DIP)
    }
    val day = WidgetModel.dayOf(now, zone)
    setInt(disc, "setBackgroundResource",
      if (record == null) R.drawable.ohcal_widget_compact_ring else R.drawable.ohcal_widget_compact_disc)
    drawWidgetLabel(R.id.ohcal_compact_weekday, context, stamp(now, "EEE", zone, locale).trimEnd('.').takeIf { record != null },
      R.color.ohcal_widget_on_hot, line = 14f)
    setViewVisibility(R.id.ohcal_compact_date, if (record == null) View.GONE else View.VISIBLE)
    if (record != null) drawWidgetText(R.id.ohcal_compact_date, context, day.dom.toString(), diameter * 0.44f, R.color.ohcal_widget_on_hot)
    setOnClickPendingIntent(R.id.ohcal_compact_root, tap.day(day))
  }

  private fun next(context: Context, record: Snapshot?, now: Long, zone: java.util.TimeZone, locale: Locale, tap: Taps, height: Int, width: Int) =
    RemoteViews(context.packageName, R.layout.ohcal_widget_next).apply {
      val model = WidgetModel.next(record, now, zone)
      drawWidgetLabel(R.id.ohcal_n_weekday, context, stamp(now, "EEEE", zone, locale))
      drawWidgetText(R.id.ohcal_n_date, context, model.day.dom.toString(), 44f,
        dotView = R.id.ohcal_n_dot, dotColor = R.color.ohcal_widget_hot)
      setImageViewBitmap(R.id.ohcal_n_line, dayLine(context, record, now, zone, width - 32))
      val tall = height >= 145
      setViewVisibility(R.id.ohcal_n_line, if (tall) View.VISIBLE else View.GONE)
      val entries = if (tall) listOfNotNull(model.on, model.next) else emptyList()
      val rows = listOf(
        listOf(R.id.ohcal_n_r1, R.id.ohcal_n_r1_title, R.id.ohcal_n_r1_sub),
        listOf(R.id.ohcal_n_r2, R.id.ohcal_n_r2_title, R.id.ohcal_n_r2_sub),
      )
      for ((index, ids) in rows.withIndex()) {
        val event = entries.getOrNull(index)
        setViewVisibility(ids[0], if (event == null) View.GONE else View.VISIBLE)
        if (event != null) {
          drawWidgetLabel(ids[1], context, label(context, event), R.color.ohcal_widget_ink,
            font = R.font.hanken_600, width = width - 32, mark = hue(context, event.widget?.hue))
          val until = event.untilMs
          val time = if (until == null) eventTime(event.startMs, zone, locale)
            else context.getString(R.string.ohcal_widget_until, eventTime(until, zone, locale))
          drawWidgetLabel(ids[2], context, time, if (until == null) R.color.ohcal_widget_ink_2 else R.color.ohcal_widget_hot,
            font = if (until == null) R.font.hanken_400 else R.font.hanken_700)
          setOnClickPendingIntent(ids[0], tap.event(event))
        }
      }
      drawWidgetLabel(R.id.ohcal_n_nothing, context, context.getString(R.string.ohcal_widget_nothing).takeIf { tall && model.nothing },
        font = R.font.hanken_400)
      drawWidgetLabel(R.id.ohcal_n_open, context, "•".takeIf { model.open }, R.color.ohcal_widget_hot)
      setOnClickPendingIntent(R.id.ohcal_n, tap.day(model.day))
    }

  private fun shortToday(
    context: Context, record: Snapshot?, now: Long, zone: java.util.TimeZone, locale: Locale, tap: Taps, height: Int, width: Int,
  ) =
    RemoteViews(context.packageName, R.layout.ohcal_widget_today_short).apply {
      val day = WidgetModel.shortToday(record, now, zone)
      val event = day.event
      val caption = todayCaption(context, day.emptyDay)
      // The line and its gap take 20 dp, followed by the caption and optional single-line event.
      val contentHeight = if (event == null) 36 else 52
      val verticalPadding = if (caption == null) 16 else ((height - contentHeight) / 2).coerceIn(0, 16)
      val density = context.resources.displayMetrics.density
      val side = (16 * density).roundToInt()
      val vertical = (verticalPadding * density).roundToInt()
      setViewPadding(R.id.ohcal_t, side, vertical, side, vertical)
      drawWidgetLabel(R.id.ohcal_t_weekday, context, stamp(now, "EEEE", zone, locale))
      drawWidgetText(R.id.ohcal_t_date, context, day.day.dom.toString(), 44f,
        dotView = R.id.ohcal_t_dot, dotColor = R.color.ohcal_widget_hot)
      val action = event?.let(tap::join)
      val lineWidth = width - 48 - 82 - if (action == null) 0 else 90
      setImageViewBitmap(R.id.ohcal_t_line, dayLine(context, record, now, zone, lineWidth))
      drawWidgetLabel(R.id.ohcal_t_r1_join, context, context.getString(R.string.ohcal_widget_join).takeIf { action != null },
        R.color.ohcal_widget_sheet)
      setOnClickPendingIntent(R.id.ohcal_t_r1_join, action)
      setViewVisibility(R.id.ohcal_t_r1, if (event == null) View.GONE else View.VISIBLE)
      if (event != null) {
        val until = event.untilMs
        val time = if (until != null) context.getString(R.string.ohcal_widget_until, eventTime(until, zone, locale))
          else eventTime(event.startMs, zone, locale, event.dow != null)
        val title = label(context, event)
        drawWidgetLabel(R.id.ohcal_t_r1_title, context, if (caption == null) title else "$time · $title",
          R.color.ohcal_widget_ink, font = R.font.hanken_600, width = width - 130, mark = hue(context, event.widget?.hue))
        drawWidgetLabel(R.id.ohcal_t_r1_time, context, time.takeIf { caption == null },
          if (until != null) R.color.ohcal_widget_hot else R.color.ohcal_widget_ink_2,
          font = if (until != null) R.font.hanken_700 else R.font.hanken_400)
        setOnClickPendingIntent(R.id.ohcal_t_r1, tap.event(event))
      }
      drawWidgetLabel(R.id.ohcal_t_nothing, context, caption,
        font = R.font.hanken_400)
      setOnClickPendingIntent(R.id.ohcal_t, tap.day(day.day))
    }

  private fun today(context: Context, record: Snapshot?, now: Long, zone: java.util.TimeZone, locale: Locale, tap: Taps, height: Int, width: Int) =
    RemoteViews(context.packageName, R.layout.ohcal_widget_today).apply {
      val capacity = ((height - 108) / 22).coerceIn(1, 5)
      val fitted = WidgetModel.today(record, now, zone, capacity)
      val model = if (fitted.more > 0 && capacity > 1) WidgetModel.today(record, now, zone, capacity - 1) else fitted
      drawWidgetLabel(R.id.ohcal_t_weekday, context, stamp(now, "EEEE", zone, locale))
      val date = model.day.dom.toString()
      drawWidgetText(R.id.ohcal_t_date, context, date, if (height < 145) 44f else 56f,
        dotView = R.id.ohcal_t_dot, dotColor = R.color.ohcal_widget_hot)
      val headerWidth = widgetNumeralWidth(context, date, if (height < 145) 44f else 56f)
      setImageViewBitmap(R.id.ohcal_t_line, dayLine(context, record, now, zone, width - 48 - headerWidth))
      val rows = listOf(
        listOf(R.id.ohcal_t_r1, R.id.ohcal_t_r1_time, R.id.ohcal_t_r1_title, R.id.ohcal_t_r1_join),
        listOf(R.id.ohcal_t_r2, R.id.ohcal_t_r2_time, R.id.ohcal_t_r2_title, R.id.ohcal_t_r2_join),
        listOf(R.id.ohcal_t_r3, R.id.ohcal_t_r3_time, R.id.ohcal_t_r3_title, R.id.ohcal_t_r3_join),
        listOf(R.id.ohcal_t_r4, R.id.ohcal_t_r4_time, R.id.ohcal_t_r4_title, R.id.ohcal_t_r4_join),
        listOf(R.id.ohcal_t_r5, R.id.ohcal_t_r5_time, R.id.ohcal_t_r5_title, R.id.ohcal_t_r5_join),
      )
      for ((index, ids) in rows.withIndex()) {
        val event = model.rows.getOrNull(index) ?: model.afterToday.takeIf { index == 0 }
        row(context, ids, event, zone, locale, tap)
      }
      drawWidgetLabel(R.id.ohcal_t_more, context, context.getString(R.string.ohcal_widget_more, model.more).takeIf { model.more > 0 })
      drawWidgetLabel(R.id.ohcal_t_nothing, context, todayCaption(context, model.emptyDay),
        font = R.font.hanken_400)
      val waiting = record?.toAnswer ?: 0
      drawWidgetLabel(R.id.ohcal_t_invites, context, context.getString(R.string.ohcal_widget_waiting, waiting).takeIf { waiting > 0 },
        R.color.ohcal_widget_ink, mark = context.getColor(R.color.ohcal_widget_hot))
      setOnClickPendingIntent(R.id.ohcal_t_invites, tap.invitations())
      setOnClickPendingIntent(R.id.ohcal_t, tap.day(model.day))
    }

  private fun todayCaption(context: Context, emptyDay: WidgetModel.EmptyDay?): String? = when (emptyDay) {
    WidgetModel.EmptyDay.FREE -> context.getString(R.string.ohcal_widget_today_free)
    WidgetModel.EmptyDay.FINISHED -> context.getString(R.string.ohcal_widget_today_finished)
    null -> null
  }

  private val weekDates = intArrayOf(R.id.ohcal_w_date_0, R.id.ohcal_w_date_1, R.id.ohcal_w_date_2, R.id.ohcal_w_date_3, R.id.ohcal_w_date_4, R.id.ohcal_w_date_5, R.id.ohcal_w_date_6)
  private val weekLetters = intArrayOf(R.id.ohcal_w_letter_0, R.id.ohcal_w_letter_1, R.id.ohcal_w_letter_2, R.id.ohcal_w_letter_3, R.id.ohcal_w_letter_4, R.id.ohcal_w_letter_5, R.id.ohcal_w_letter_6)
  private val weekMarks = intArrayOf(R.id.ohcal_w_mark_0, R.id.ohcal_w_mark_1, R.id.ohcal_w_mark_2, R.id.ohcal_w_mark_3, R.id.ohcal_w_mark_4, R.id.ohcal_w_mark_5, R.id.ohcal_w_mark_6)
  private val monthDates = intArrayOf(R.id.ohcal_m_0, R.id.ohcal_m_1, R.id.ohcal_m_2, R.id.ohcal_m_3, R.id.ohcal_m_4, R.id.ohcal_m_5, R.id.ohcal_m_6,
    R.id.ohcal_m_7, R.id.ohcal_m_8, R.id.ohcal_m_9, R.id.ohcal_m_10, R.id.ohcal_m_11, R.id.ohcal_m_12, R.id.ohcal_m_13,
    R.id.ohcal_m_14, R.id.ohcal_m_15, R.id.ohcal_m_16, R.id.ohcal_m_17, R.id.ohcal_m_18, R.id.ohcal_m_19, R.id.ohcal_m_20,
    R.id.ohcal_m_21, R.id.ohcal_m_22, R.id.ohcal_m_23, R.id.ohcal_m_24, R.id.ohcal_m_25, R.id.ohcal_m_26, R.id.ohcal_m_27,
    R.id.ohcal_m_28, R.id.ohcal_m_29, R.id.ohcal_m_30, R.id.ohcal_m_31, R.id.ohcal_m_32, R.id.ohcal_m_33, R.id.ohcal_m_34,
    R.id.ohcal_m_35, R.id.ohcal_m_36, R.id.ohcal_m_37, R.id.ohcal_m_38, R.id.ohcal_m_39, R.id.ohcal_m_40, R.id.ohcal_m_41)

  private fun weekStroke(context: Context, day: WidgetModel.WeekDay, now: Long, zone: java.util.TimeZone, trackHeight: Float): Bitmap {
    val density = context.resources.displayMetrics.density
    val bitmap = Bitmap.createBitmap(kotlin.math.ceil(16 * density).toInt(), kotlin.math.ceil(trackHeight * density).toInt(),
      Bitmap.Config.ARGB_8888).apply { this.density = context.resources.displayMetrics.densityDpi }
    val canvas = Canvas(bitmap).apply { scale(density, density) }
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    paint.color = context.getColor(R.color.ohcal_widget_line)
    canvas.drawRoundRect(7f, 0f, 9f, trackHeight, 2f, 2f, paint)
    val date = day.day
    val clock = java.util.Calendar.getInstance(zone).apply {
      clear()
      set(date.year, date.month - 1, date.dom)
    }
    val startOfDay = clock.timeInMillis
    clock.add(java.util.Calendar.DAY_OF_MONTH, 1)
    val endOfDay = clock.timeInMillis
    val dayLength = (endOfDay - startOfDay).coerceAtLeast(1)
    fun position(at: Long) = trackHeight * ((at - startOfDay).toFloat() / dayLength).coerceIn(0f, 1f)
    paint.color = context.getColor(R.color.ohcal_widget_ink)
    canvas.drawRoundRect(6f, 0f, 10f, position(now), 2f, 2f, paint)
    if (day.marked && day.events.isEmpty() && day.marks.isNullOrEmpty()) {
      paint.color = context.getColor(R.color.ohcal_widget_ink_2)
      canvas.drawRoundRect(4f, trackHeight / 2 - 2f, 12f, trackHeight / 2 + 2f, 2f, 2f, paint)
    }

    for (event in day.events) {
      if (day.marks != null && !event.allDay) continue
      val start = if (event.allDay) 2f else position(event.startMs)
      val end = if (event.allDay) trackHeight - 2f else position(event.endMs ?: event.startMs)
      paint.color = hue(context, event.widget?.hue)
      canvas.drawRoundRect(4f, (start - 2f).coerceIn(0f, trackHeight - 4f), 12f, (end.coerceAtLeast(start) + 2f).coerceIn(4f, trackHeight), 2f, 2f, paint)
    }
    for (mark in day.marks.orEmpty()) {
      val end = mark.endMs ?: mark.startMs
      if (mark.startMs >= endOfDay || (mark.startMs < startOfDay && end <= startOfDay)) continue
      paint.color = hue(context, mark.hue)
      canvas.drawRoundRect(4f, (position(mark.startMs) - 2f).coerceIn(0f, trackHeight - 4f), 12f,
        (position(end) + 2f).coerceIn(4f, trackHeight), 2f, 2f, paint)
    }
    if (day.today) {
      val center = position(now).coerceIn(6f, trackHeight - 6f)
      paint.color = context.getColor(R.color.ohcal_widget_sheet)
      canvas.drawCircle(8f, center, 8f, paint)
      paint.color = context.getColor(R.color.ohcal_widget_hot)
      canvas.drawCircle(8f, center, 6f, paint)
    }
    return bitmap
  }

  private fun week(context: Context, record: Snapshot?, now: Long, zone: java.util.TimeZone, locale: Locale, tap: Taps, height: Int, width: Int) =
    RemoteViews(context.packageName, R.layout.ohcal_widget_week).apply {
      val model = WidgetModel.week(record, now, zone)
      val inline = width >= 340 && model.toAnswer > 0
      val footer = if (!inline && model.toAnswer > 0) 20 else 0
      val trackHeight = (height - 87 - 28 - footer).coerceIn(16, if (width >= 340) 88 else 80)
      val weekday = java.text.DateFormatSymbols(locale).shortWeekdays
      for ((index, entry) in model.days.withIndex()) {
        drawWidgetLabel(weekLetters[index], context, weekday[entry.day.dow + 1].take(1), font = R.font.hanken_400)
        drawWidgetLabel(weekDates[index], context, entry.day.dom.toString(),
          if (entry.today) R.color.ohcal_widget_on_hot else R.color.ohcal_widget_ink,
          font = if (entry.today) R.font.hanken_700 else R.font.hanken_600, size = 16f, line = 19f)
        setContentDescription(weekDates[index], dateName(context, entry.day, entry.today, zone, locale))
        setOnClickPendingIntent(weekDates[index], tap.day(entry.day))
        setInt(weekDates[index], "setBackgroundResource", if (entry.today) R.drawable.ohcal_widget_week_disc else 0)
        setImageViewBitmap(weekMarks[index], weekStroke(context, entry, now, zone, trackHeight.toFloat()))
      }
      setViewVisibility(R.id.ohcal_w_summary, if (inline) View.GONE else View.VISIBLE)
      setViewVisibility(R.id.ohcal_w_inline_summary, if (inline) View.VISIBLE else View.GONE)
      val eventRow = if (inline) {
        listOf(R.id.ohcal_w_inline_event, R.id.ohcal_w_inline_time, R.id.ohcal_w_inline_title, R.id.ohcal_w_inline_join)
      } else {
        listOf(R.id.ohcal_w_r1, R.id.ohcal_w_r1_time, R.id.ohcal_w_r1_title, R.id.ohcal_w_r1_join)
      }
      row(context, eventRow, model.next ?: model.after, zone, locale, tap)
      val invitations = if (inline) R.id.ohcal_w_inline_foot else R.id.ohcal_w_foot
      setViewVisibility(invitations, if (model.toAnswer > 0) View.VISIBLE else View.GONE)
      if (model.toAnswer > 0) {
        val count = if (inline) R.id.ohcal_w_inline_count else R.id.ohcal_w_foot_count
        val words = if (inline) R.id.ohcal_w_inline_words else R.id.ohcal_w_foot_words
        drawWidgetLabel(count, context, model.toAnswer.toString(), R.color.ohcal_widget_ink)
        drawWidgetLabel(words, context, context.getString(R.string.ohcal_widget_to_answer), R.color.ohcal_widget_ink)
        setOnClickPendingIntent(invitations, tap.invitations())
      }
      drawWidgetLabel(R.id.ohcal_w_nothing, context, context.getString(R.string.ohcal_widget_nothing).takeIf { model.nothing },
        font = R.font.hanken_400)
      setOnClickPendingIntent(R.id.ohcal_w, tap.day(WidgetModel.dayOf(now, zone)))
    }

  private fun month(context: Context, record: Snapshot?, now: Long, zone: java.util.TimeZone, locale: Locale, tap: Taps, height: Int, width: Int) =
    RemoteViews(context.packageName, R.layout.ohcal_widget_month).apply {
      val model = WidgetModel.month(record, now, zone)
      val large = height >= 270 && width >= 256
      drawWidgetText(R.id.ohcal_m_name, context, stamp(now, "LLLL", zone, locale), if (large) 20f else 16f,
        dotView = R.id.ohcal_m_dot, dotColor = R.color.ohcal_widget_hot, heading = true)
      val weekdays = java.text.DateFormatSymbols(locale).shortWeekdays
      val headings = listOf(R.id.ohcal_m_day_0, R.id.ohcal_m_day_1, R.id.ohcal_m_day_2, R.id.ohcal_m_day_3,
        R.id.ohcal_m_day_4, R.id.ohcal_m_day_5, R.id.ohcal_m_day_6)
      setViewVisibility(R.id.ohcal_m_week_5, if (model.firstDow + model.days > 35) View.VISIBLE else View.GONE)
      for ((index, id) in headings.withIndex()) {
        drawWidgetLabel(id, context, weekdays[(index + 1) % 7 + 1].take(1), font = R.font.hanken_400,
          size = if (large) 13f else 12f, line = 15f)
      }
      val waiting = record?.toAnswer ?: 0
      drawWidgetLabel(R.id.ohcal_m_invites, context,
        context.getString(R.string.ohcal_widget_waiting, waiting).takeIf { large && waiting > 0 },
        R.color.ohcal_widget_ink, mark = context.getColor(R.color.ohcal_widget_hot))
      setOnClickPendingIntent(R.id.ohcal_m_invites, tap.invitations())
      val next = if (large) WidgetModel.week(record, now, zone).next else null
      row(context, listOf(R.id.ohcal_m_next, R.id.ohcal_m_next_time, R.id.ohcal_m_next_title), next, zone, locale, tap)
      for ((index, id) in monthDates.withIndex()) {
        val day = index - model.firstDow + 1
        val colour = when (day) {
          model.today -> R.color.ohcal_widget_on_hot
          in model.marked -> R.color.ohcal_widget_ink
          else -> R.color.ohcal_widget_ink_2
        }
        val font = when {
          day == model.today || day in model.marked -> R.font.hanken_700
          large -> R.font.hanken_600
          else -> R.font.hanken_400
        }
        val colours = if (large) model.colours[day].orEmpty().map { hue(context, it) } else emptyList()
        val date = if (day in 1..model.days) WidgetModel.Day(model.year, model.month, day, 0) else null
        drawWidgetLabel(id, context, if (day in 1..model.days) day.toString() else "", colour, font,
          size = if (large) 13f else 12f, line = if (large) 24f else 17f, markers = colours)
        setContentDescription(id, date?.let { dateName(context, it, day == model.today, zone, locale) })
        setInt(id, "setBackgroundResource", when {
          day != model.today -> 0
          large -> R.drawable.ohcal_widget_month_disc_large
          else -> R.drawable.ohcal_widget_month_disc
        })
        setOnClickPendingIntent(id, date?.let { tap.day(it) })
      }
      setOnClickPendingIntent(R.id.ohcal_m_name, tap.month(model.year, model.month))
      setOnClickPendingIntent(R.id.ohcal_m, tap.month(model.year, model.month))
    }

  private class Taps(
    private val context: Context, private val generation: String?, private val record: Snapshot?, private val now: Long,
  ) {
    fun openApp() = open(context)
    fun day(day: WidgetModel.Day): PendingIntent? {
      val id = generation ?: return open(context)
      return open(context, id, String.format(Locale.ROOT, "d%04d-%02d-%02d", day.year, day.month, day.dom))
    }

    fun month(year: Int, month: Int): PendingIntent? {
      val id = generation ?: return open(context)
      return open(context, id, String.format(Locale.ROOT, "m%04d-%02d-01", year, month))
    }

    fun invitations(): PendingIntent? = generation?.let { open(context, it, "invitations") }

    private var joinPlaced = false
    fun join(row: WidgetModel.Row): PendingIntent? {
      val end = record?.days?.flatMap { it.events }?.firstOrNull { it.eventId == row.eventId && it.startMs == row.startMs }?.endMs
      if (joinPlaced || row.widget?.call != true || end == null || now < row.startMs - 600_000 || now > end) return null
      val action = event(row, "j")
      if (action != null) joinPlaced = true
      return action
    }

    fun event(row: WidgetModel.Row, kind: String = "e"): PendingIntent? {
      val id = generation ?: return null
      if (row.label.word == "busy") return null
      val index = record?.days?.flatMap { it.events }?.indexOfFirst { it.eventId == row.eventId && it.startMs == row.startMs }
      return if (index != null && index >= 0) open(context, id, "$kind$index") else null
    }
  }

  fun reminder(context: Context, pairing: String, alert: Ahead) =
    open(context, widgetAccountTag(pairing), reminderTag(pairing, alert.eventId, alert.startMs), alert.startMs)

  private fun open(context: Context, generation: String? = null, selection: String? = null, start: Long? = null): PendingIntent? {
    val activity = context.packageManager.getLaunchIntentForPackage(context.packageName)?.component ?: return null
    val scheme = if (context.packageName.endsWith(".preview")) "ohcal-preview" else "ohcal"
    val target = if (generation == null || selection == null) Uri.parse("$scheme://door")
      else Uri.Builder().scheme(scheme).authority("calendar-widget").appendPath(generation).apply {
        if (start != null) appendPath("r")
        appendPath(selection)
        if (start != null) appendPath(start.toString())
      }.build()
    val launch = Intent(Intent.ACTION_VIEW, target)
      .setComponent(activity)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE)
  }
}
