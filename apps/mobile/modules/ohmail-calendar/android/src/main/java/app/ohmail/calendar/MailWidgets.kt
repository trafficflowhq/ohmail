package app.ohmail.calendar

import android.app.KeyguardManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.appwidget.AppWidgetProviderInfo
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.AtomicFile
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject
import java.io.File
import java.util.Date
import java.util.UUID

abstract class MailWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    MailWidgets.redraw(context)
  }

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
    MailWidgets.redraw(context)
  }
}

class MailWidgetOhbox : MailWidget()
class MailWidgetDoorbell : MailWidget()
class MailWidgetAnswerLater : MailWidget()

internal object MailWidgets {
  private const val BINDING = "mailPairing"
  private const val MAX_BYTES = 12288
  private var revoked = false
  private val keys = setOf("unread", "waiting", "later", "rows", "answers")
  private val actionShape = Regex("ohbox|screener|later|reads|receipts|[ra][0-4]")
  private val idShape = Regex("[A-Za-z0-9._:-]{1,128}")
  private val squaresShape = Regex("[urs]{1,7}")
  private val providers = listOf(MailWidgetOhbox::class.java, MailWidgetDoorbell::class.java, MailWidgetAnswerLater::class.java)
  private val rowViews = intArrayOf(R.id.mail_widget_row_0, R.id.mail_widget_row_1, R.id.mail_widget_row_2,
    R.id.mail_widget_row_3, R.id.mail_widget_row_4)

  private val rowSquares = intArrayOf(R.id.mail_widget_squares_0, R.id.mail_widget_squares_1, R.id.mail_widget_squares_2, R.id.mail_widget_squares_3, R.id.mail_widget_squares_4)
  private val rowTimes = intArrayOf(R.id.mail_widget_time_0, R.id.mail_widget_time_1, R.id.mail_widget_time_2, R.id.mail_widget_time_3, R.id.mail_widget_time_4)
  private val rowTimeSpacers = intArrayOf(R.id.mail_widget_time_spacer_0, R.id.mail_widget_time_spacer_1,
    R.id.mail_widget_time_spacer_2, R.id.mail_widget_time_spacer_3, R.id.mail_widget_time_spacer_4)
  private val rowDetails = intArrayOf(R.id.mail_widget_details_0, R.id.mail_widget_details_1, R.id.mail_widget_details_2, R.id.mail_widget_details_3, R.id.mail_widget_details_4)

  private fun file(context: Context) = AtomicFile(File(context.noBackupFilesDir, "mail-widget"))

  private fun record(text: String): JSONObject? = try {
    val value = JSONObject(text)
    require(value.keys().asSequence().toSet() - setOf("foot", "freshness") == keys)
    if (value.has("freshness")) {
      val freshness = value.getJSONObject("freshness")
      require(freshness.keys().asSequence().toSet() == setOf("checkedAt", "offline"))
      val checkedAt = freshness.get("checkedAt")
      require((checkedAt is Int || checkedAt is Long) && freshness.getLong("checkedAt") in 0..8_640_000_000_000_000L)
      require(freshness.get("offline") is Boolean)
    }
    if (value.has("foot")) {
      val foot = value.getJSONObject("foot")
      require(foot.keys().asSequence().toSet() == setOf("news", "receipts"))
      for (key in listOf("news", "receipts")) require(foot.get(key) is Int && foot.getInt(key) in 0..9999)
    }
    for (key in listOf("unread", "waiting", "later")) require(value.get(key) is Int && value.getInt(key) in 0..9999)
    for ((key, count) in listOf("rows" to "unread", "answers" to "later")) {
      val rows = value.getJSONArray(key)
      require(rows.length() <= minOf(5, value.getInt(count)))
      for (i in 0 until rows.length()) {
        val row = rows.getJSONObject(i)
        val fields = setOf("id", "at", "squares")
        require(row.keys().asSequence().toSet() == if (row.has("details")) fields + "details" else fields)
        if (row.has("details")) {
          val details = row.getJSONObject("details")
          require(details.keys().asSequence().toSet() == setOf("sender", "subject"))
          for (field in listOf("sender", "subject")) {
            val text = details.get(field) as String
            require(CalendarSnapshot.widgetText(text) == text)
          }
        }
        require(idShape.matches(row.get("id") as String) && squaresShape.matches(row.get("squares") as String))
        val at = row.get("at")
        require((at is Int || at is Long) && row.getLong("at") in 0..8_640_000_000_000_000L)
      }
    }
    value
  } catch (_: Exception) { null }

  private data class Active(val pairing: String, val generation: String, val record: JSONObject)

  private fun saved(context: Context): Active? = try {
    val bytes = file(context).readFully()
    if (revoked || bytes.size > MAX_BYTES) null else {
      val lines = bytes.toString(Charsets.UTF_8).split('\n', limit = 3)
      val pairing = lines[0]
      val widget = lines.getOrNull(2)?.let(::record)
      if (widget == null || !LiveInstanceGate.isInstance(pairing)) null else Active(pairing, lines[1], widget)
    }
  } catch (_: Exception) { null }

  fun clear(context: Context) = CalendarStore.locked {
    revoked = true
    val destination = file(context)
    val stream = try { destination.startWrite() } catch (_: Exception) { null }
    val fenced = if (stream == null) false else try {
      stream.write("revoked".toByteArray())
      destination.finishWrite(stream)
      true
    } catch (_: Exception) {
      destination.failWrite(stream)
      false
    }
    destination.delete()
    val hidden = runCatching { redraw(context, showData = false) }.isSuccess
    (fenced || !destination.baseFile.exists()) && hidden
  }

  fun clearIfForeign(context: Context, pairing: String?): Boolean =
    (pairing != null && saved(context)?.pairing == pairing) || clear(context)

  fun clearIfOwner(context: Context, pairing: String): Boolean =
    saved(context)?.let { it.pairing != pairing } == true || clear(context)

  fun keep(context: Context, pairing: String, text: String?): Boolean = CalendarStore.locked {
    if (!CalendarLive.allows(pairing)) return@locked false
    if (text == null) return@locked clear(context)
    if (!WidgetProfiles.previewAllowed(context)) return@locked false
    if (text.toByteArray().size > MAX_BYTES - 100) return@locked false
    val parsed = record(text) ?: return@locked false
    if (!detailsWanted(context, pairing)) {
      for (key in listOf("rows", "answers")) {
        val items = parsed.getJSONArray(key)
        for (index in 0 until items.length()) items.getJSONObject(index).remove("details")
      }
    }
    val destination = file(context)
    val stream = try { destination.startWrite() } catch (_: Exception) { return@locked false }
    try {
      stream.write("$pairing\n${UUID.randomUUID()}\n$parsed".toByteArray())
      destination.finishWrite(stream)
    } catch (_: Exception) {
      destination.failWrite(stream)
      return@locked false
    }
    revoked = false
    redraw(context)
    true
  }

  fun target(context: Context, pairing: String, generation: String, action: String): String? = CalendarStore.locked {
    if (!actionShape.matches(action) || !WidgetProfiles.previewAllowed(context) || !CalendarLive.allows(pairing)) return@locked null
    val current = saved(context) ?: return@locked null
    if (current.pairing != pairing || current.generation != generation) return@locked null
    if (action.length != 2) return@locked action
    val list = if (action.startsWith("a")) "answers" else "rows"
    current.record.getJSONArray(list).optJSONObject(action[1].digitToInt())?.getString("id")
  }

  fun redraw(context: Context, showData: Boolean = true) = CalendarStore.locked {
    val manager = AppWidgetManager.getInstance(context)
    val words = widgetContext(context)
    val current = if (!showData || !WidgetProfiles.previewAllowed(context)) null else saved(context)
    val profiles = WidgetProfiles.ids(context).toSet()
    for (provider in providers) for (id in manager.getAppWidgetIds(ComponentName(context, provider))) {
      val options = manager.getAppWidgetOptions(id)
      val bound = WidgetProfiles.account(options, BINDING)
      val data = current?.takeIf { bound == it.pairing && isHome(options) && bound in profiles }
      val kind = when (provider) {
        MailWidgetDoorbell::class.java -> "screener"
        MailWidgetAnswerLater::class.java -> "later"
        else -> "ohbox"
      }
      val views = widgetViews(options) { width, height ->
        view(words, kind, data, bound != null && bound in profiles, options, width, height)
      }
      manager.updateAppWidget(id, views)
    }
  }

  fun detailsWanted(context: Context, pairing: String): Boolean {
    val keyguard = context.getSystemService(KeyguardManager::class.java) ?: return false
    if (!keyguard.isDeviceSecure || !WidgetProfiles.previewAllowed(context) || !CalendarLive.allows(pairing)) return false
    val manager = AppWidgetManager.getInstance(context)
    return providers.filterNot { it == MailWidgetDoorbell::class.java }.any { provider ->
      manager.getAppWidgetIds(ComponentName(context, provider)).any { id ->
        val options = manager.getAppWidgetOptions(id)
        isHome(options) && WidgetProfiles.account(options, BINDING) == pairing && options.getBoolean(WidgetProfiles.DETAILS)
      }
    }
  }

  private fun isHome(options: Bundle) =
    options.getInt(AppWidgetManager.OPTION_APPWIDGET_HOST_CATEGORY) == AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN

  private fun view(
    context: Context, kind: String, active: Active?, configured: Boolean, options: Bundle, width: Int, height: Int,
  ): RemoteViews {
    val bell = kind == "screener"
    val later = kind == "later"
    val short = height < 145
    val wide = width >= 256
    val large = !later && width > 200 && height >= 270
    val shortWide = short && width > 200
    val layout = when {
      bell -> R.layout.ohmail_widget_doorbell
      active == null -> R.layout.ohmail_widget_mail_disconnected
      shortWide -> R.layout.ohmail_widget_mail_strip
      wide && !large -> R.layout.ohmail_widget_mail_wide
      else -> R.layout.ohmail_widget_mail
    }
    val views = RemoteViews(context.packageName, layout)
    val record = active?.record
    val amount = record?.getInt(if (bell) "waiting" else if (later) "later" else "unread")
    val shortcut = active?.let { open(context, it.generation, kind) } ?: open(context)
    views.setOnClickPendingIntent(R.id.mail_widget_root, shortcut)
    if (layout == R.layout.ohmail_widget_mail_disconnected) {
      val heading = when {
        !configured -> R.string.ohmail_widget_no_mailbox
        later -> R.string.ohmail_widget_answer_later
        else -> R.string.ohmail_widget_ohbox
      }
      views.drawWidgetText(R.id.mail_widget_heading, context, context.getString(heading).trimEnd('.'), 20f,
        dotView = R.id.mail_widget_heading_dot, heading = true)
      views.drawWidgetLabel(R.id.mail_widget_connect, context,
        context.getString(if (configured) R.string.widget_open else R.string.widget_connect).takeIf { !short },
        R.color.ohcal_widget_sheet)
      views.setOnClickPendingIntent(R.id.mail_widget_connect, shortcut)
      return views
    }

    val format = android.text.format.DateFormat.getTimeFormat(context)
    val freshness = record?.optJSONObject("freshness")
    val checkedAt = freshness?.getLong("checkedAt")
    val offline = freshness?.getBoolean("offline") == true
    val stale = checkedAt != null && (offline || System.currentTimeMillis() - checkedAt >= 3_600_000L)
    val freshnessWords = if (stale && checkedAt != null) {
      if (offline) context.getString(R.string.ohmail_widget_offline)
      else context.getString(R.string.ohmail_widget_checked, format.format(Date(checkedAt)))
    } else null
    val count = amount?.takeIf { it > 0 }?.let { if (it > 99) "99+" else it.toString() }.orEmpty()
    fun bellName(number: Int?, freshness: String?): String = listOfNotNull(
      context.getString(R.string.ohmail_widget_doorbell), number?.toString(), freshness,
    ).joinToString(", ")
    if (bell) {
      val diameter = if (Build.VERSION.SDK_INT >= 31) minOf(width, height).coerceAtLeast(1).toFloat() else 48f
      val disc = diameter * if (count.isEmpty()) 0.4f else 1f
      if (Build.VERSION.SDK_INT >= 31) {
        views.setViewLayoutWidth(R.id.mail_widget_count, disc, TypedValue.COMPLEX_UNIT_DIP)
        views.setViewLayoutHeight(R.id.mail_widget_count, disc, TypedValue.COMPLEX_UNIT_DIP)
      }
      val countScale = when {
        (amount ?: 0) > 99 -> 0.34f
        (amount ?: 0) > 9 -> 0.46f
        else -> 0.56f
      }
      views.drawWidgetText(R.id.mail_widget_count, context, count, diameter * countScale,
        if (stale) R.color.ohcal_widget_ink_2 else R.color.ohmail_widget_on_hot)
      views.setContentDescription(R.id.mail_widget_count, bellName(amount, freshnessWords))
      val backdrop = if (amount == null) R.drawable.ohcal_widget_compact_ring
        else if (count.isEmpty()) R.drawable.ohcal_widget_ink_dot
        else if (stale) R.drawable.ohmail_widget_stale_bell
        else R.drawable.ohmail_widget_hot_dot
      views.setInt(R.id.mail_widget_count, "setBackgroundResource", backdrop)
      return views
    }
    val boldSize = if (large && (amount ?: 0) < 100) 72f else if (short) 44f else 56f
    views.drawWidgetText(R.id.mail_widget_count, context, count, boldSize, dotView = R.id.mail_widget_dot,
      dotColor = when {
        stale -> R.color.ohcal_widget_ink_2
        count.isEmpty() -> R.color.ohcal_widget_ink
        else -> R.color.ohmail_widget_hot
      }, hollow = stale)
    val showDetails = options.getBoolean(WidgetProfiles.DETAILS) &&
      context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true
    val waiting = record?.getInt("waiting") ?: 0
    val capsule = waiting.takeIf { !later && waiting > 0 && (wide || large) && !short }
    views.drawWidgetLabel(R.id.mail_widget_capsule, context, capsule?.toString(), R.color.ohmail_widget_on_hot)
    views.setContentDescription(R.id.mail_widget_capsule, capsule?.let { bellName(it, null) })
    views.setOnClickPendingIntent(R.id.mail_widget_capsule, active?.let { open(context, it.generation, "screener") })
    val foot = record?.optJSONObject("foot")
    if (layout == R.layout.ohmail_widget_mail) {
      views.setViewVisibility(R.id.mail_widget_foot, if (!later && large && foot != null) View.VISIBLE else View.GONE)
      views.setViewVisibility(R.id.mail_widget_rows_spacer, if (large || !wide && !short) View.VISIBLE else View.GONE)
    }
    if (layout == R.layout.ohmail_widget_mail && foot != null) {
      val entries = listOf(
        Triple(R.id.mail_widget_news, R.string.ohmail_widget_news, "reads" to foot.getInt("news")),
        Triple(R.id.mail_widget_receipts, R.string.ohmail_widget_receipts, "receipts" to foot.getInt("receipts")),
        Triple(R.id.mail_widget_later, R.string.ohmail_widget_later, "later" to record.getInt("later")),
      )
      for ((id, label, destination) in entries) {
        views.drawWidgetLabel(id, context, context.getString(label, destination.second), width = width / 3 - 10)
        views.setOnClickPendingIntent(id, open(context, active.generation, destination.first))
      }
    }
    val heading = when {
      amount == null -> R.string.ohmail_widget_no_mailbox
      later && amount == 0 -> R.string.ohmail_widget_answered
      later -> R.string.ohmail_widget_answer_later
      amount == 0 -> R.string.ohmail_widget_all_read
      else -> R.string.ohmail_widget_ohbox
    }
    views.drawWidgetLabel(R.id.mail_widget_heading, context, freshnessWords ?: context.getString(heading), width = width - 32)
    views.setViewVisibility(R.id.mail_widget_count, if (amount == null || amount == 0) View.GONE else View.VISIBLE)
    val rows = record?.getJSONArray(if (later) "answers" else "rows")
    // The name of a picture shown alone: the widget's own label and the row's place, nothing of the mail.
    fun rowName(index: Int): String =
      context.getString(if (later) R.string.ohmail_widget_answer_later else R.string.ohmail_widget_ohbox) + " " + (index + 1)
    if (shortWide) {
      val strip = R.id.mail_widget_strip
      views.removeAllViews(strip)
      val stripLimit = if (showDetails) 1 else if (later) 2 else 3
      for (index in 0 until minOf(stripLimit, rows?.length() ?: 0)) {
        val row = rows?.getJSONObject(index) ?: continue
        val item = RemoteViews(context.packageName, R.layout.ohmail_widget_strip_item)
        val details = if (showDetails) row.optJSONObject("details") else null
        item.setViewVisibility(R.id.mail_widget_strip_squares, if (details == null) View.VISIBLE else View.GONE)
        item.setViewVisibility(R.id.mail_widget_strip_details, if (details == null) View.GONE else View.VISIBLE)
        if (details == null) {
          val marks = row.getString("squares").takeLast(3)
          item.setImageViewBitmap(R.id.mail_widget_strip_squares, squares(context, marks, if (later) 12 else 8, stale, owed = later))
        } else {
          item.drawWidgetLabel(R.id.mail_widget_strip_details, context, details.getString("sender"), R.color.ohcal_widget_ink,
            width = (width - 32) * 2 / 3 - 16, secondary = details.getString("subject"))
        }
        item.setContentDescription(R.id.mail_widget_strip_item, if (details == null) rowName(index) else null)
        item.setOnClickPendingIntent(R.id.mail_widget_strip_item, active?.let { open(context, it.generation, (if (later) "a" else "r") + index) })
        views.addView(strip, item)
      }
      return views
    }
    val limit = when {
      short -> 0
      large -> ((height - 144) / if (showDetails) 72 else 40).coerceIn(1, if (showDetails) 4 else 5)
      wide -> ((height - 32) / if (showDetails) 56 else if (later) 40 else 34)
        .coerceIn(1, if (later || showDetails) 4 else 5)
      showDetails -> 1
      else -> 3
    }
    val side = when {
      large || later && wide -> 16
      wide || later -> 12
      else -> 8
    }
    val showTime = large || showDetails && !wide || !wide && width > 180
    for ((index, id) in rowViews.withIndex()) {
      val row = rows?.optJSONObject(index)?.takeIf { index < limit }
      views.setViewVisibility(id, if (row == null) View.GONE else View.VISIBLE)
      if (row == null) continue
      val marks = row.getString("squares").let { if (later) it.takeLast(3) else it }
      views.setImageViewBitmap(rowSquares[index], squares(context, marks, side, stale, owed = later))
      views.setViewVisibility(rowTimeSpacers[index], if (large) View.VISIBLE else View.GONE)
      views.setViewVisibility(rowTimes[index], if (showTime) View.VISIBLE else View.GONE)
      if (showTime) views.drawWidgetLabel(rowTimes[index], context, format.format(Date(row.getLong("at"))), font = R.font.hanken_400)
      val details = if (showDetails) row.optJSONObject("details") else null
      views.setViewVisibility(rowDetails[index], if (details == null) View.GONE else View.VISIBLE)
      if (details != null) {
        views.drawWidgetLabel(rowDetails[index], context, details.getString("sender"), R.color.ohcal_widget_ink,
          size = if (large) 16f else 13f, line = if (large) 20f else 16f, width = (width - 32) / if (wide && !large) 2 else 1,
          secondary = details.getString("subject"))
      }
      views.setContentDescription(id, if (details == null && !showTime) rowName(index) else null)
      views.setOnClickPendingIntent(id, active?.let { open(context, it.generation, (if (later) "a" else "r") + index) })
    }
    return views
  }

  private fun squares(context: Context, value: String, size: Int, stale: Boolean, owed: Boolean): Bitmap {
    val scale = context.resources.displayMetrics.density
    val side = size * scale
    val gap = side / 2
    val padding = (when (size) { 8 -> 6; 12 -> 9; else -> 12 }) * scale
    val height = (if (size == 8) 22 else if (size == 12) 30 else 36) * scale
    val width = value.length * side + (value.length - 1) * gap + 2 * padding
    val after = if (owed) (if (size == 16) 8 else 4) * scale else 0f
    val totalWidth = if (owed) width + after + side else width
    val image = Bitmap.createBitmap(kotlin.math.ceil(totalWidth).toInt(), height.toInt(), Bitmap.Config.ARGB_8888)
    image.density = context.resources.displayMetrics.densityDpi
    val canvas = Canvas(image)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    paint.color = context.getColor(R.color.ohmail_widget_pill)
    canvas.drawRoundRect(0f, 0f, width, height, height / 2, height / 2, paint)
    val radius = (size / 4f) * scale
    val top = (height - side) / 2
    for ((index, state) in value.withIndex()) {
      val x = padding + index * (side + gap)
      paint.color = context.getColor(when {
        state == 'u' && !stale -> R.color.ohmail_widget_hot
        state == 's' -> R.color.ohmail_widget_square_mine
        else -> R.color.ohmail_widget_square_read
      })
      paint.style = if (state == 's') Paint.Style.STROKE else Paint.Style.FILL
      paint.strokeWidth = (if (size == 16) 3.5f else size / 4f) * scale
      val inset = if (state == 's') paint.strokeWidth / 2 else 0f
      canvas.drawRoundRect(x + inset, top + inset, x + side - inset, top + side - inset, radius, radius, paint)
    }
    if (owed) {
      paint.color = context.getColor(if (stale) R.color.ohcal_widget_ink_2 else R.color.ohmail_widget_hot)
      paint.style = Paint.Style.STROKE
      paint.strokeWidth = (when (size) { 16 -> 3.5f; 12 -> 2.5f; else -> 2f }) * scale
      val inset = paint.strokeWidth / 2
      val x = width + after
      canvas.drawRoundRect(x + inset, top + inset, x + side - inset, top + side - inset, radius, radius, paint)
    }
    return image
  }

  private fun open(context: Context, generation: String? = null, action: String? = null): PendingIntent? {
    val activity = context.packageManager.getLaunchIntentForPackage(context.packageName)?.component ?: return null
    val scheme = if (context.packageName.endsWith(".preview")) "ohmail-preview" else "ohmail"
    val uri = if (generation == null || action == null) Uri.parse("$scheme://door")
      else Uri.Builder().scheme(scheme).authority("mail-widget").appendPath(generation).appendPath(action).build()
    val launch = Intent(Intent.ACTION_VIEW, uri).setComponent(activity)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE)
  }
}
