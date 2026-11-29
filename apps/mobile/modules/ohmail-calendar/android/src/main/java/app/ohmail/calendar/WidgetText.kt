package app.ohmail.calendar

import android.appwidget.AppWidgetManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.text.TextPaint
import android.text.TextUtils
import android.util.SizeF
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import androidx.core.content.res.ResourcesCompat
import kotlin.math.ceil
import kotlin.math.roundToInt

/** Each orientation gets its own face. The reported minima can belong to different orientations. */
@Suppress("DEPRECATION")
internal fun widgetViews(options: Bundle, render: (Int, Int) -> RemoteViews): RemoteViews {
  if (Build.VERSION.SDK_INT >= 31) {
    val sizes = options.getParcelableArrayList<SizeF>(AppWidgetManager.OPTION_APPWIDGET_SIZES)
      .orEmpty().filter { it.width >= 1 && it.height >= 1 }.distinct().take(16)
    if (sizes.isNotEmpty()) return RemoteViews(sizes.associateWith { render(it.width.roundToInt(), it.height.roundToInt()) })
  }
  val width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 110)
  val height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 110)
  val wide = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, width)
  val tall = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, height)
  return RemoteViews(render(wide, height), render(width, tall))
}

private fun widgetPaint(context: Context, size: Float, font: Int, color: Int) =
  TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
    val metrics = context.resources.displayMetrics
    density = metrics.density
    typeface = ResourcesCompat.getFont(context, font)
    textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, size, metrics)
    this.color = color
  }

private fun widgetBitmap(context: Context, width: Float, height: Float) =
  Bitmap.createBitmap(ceil(width).toInt().coerceAtLeast(1), ceil(height).toInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
    .apply { density = context.resources.displayMetrics.densityDpi }

private fun RemoteViews.widgetInk(view: Int, context: Context, color: Int): Int {
  if (Build.VERSION.SDK_INT < 31) return context.getColor(color)
  setColorStateList(view, "setImageTintList", color)
  return Color.WHITE
}

private fun tracking(paint: Paint, text: String) =
  if (text.all { it in '0'..'9' || it == '+' }) paint.textSize * -0.04f else 0f

internal fun widgetNumeralWidth(context: Context, text: String, size: Float): Int {
  val paint = widgetPaint(context, size, R.font.bricolage_800, Color.WHITE)
  return ceil((paint.measureText(text) + tracking(paint, text) * text.length + paint.textSize * 0.31f) / paint.density).toInt()
}

/** Before sending RemoteViews, draw the shipped display face and set the oh dot on the same baseline. */
internal fun RemoteViews.drawWidgetText(
  view: Int, context: Context, text: String, size: Float, color: Int = R.color.ohcal_widget_ink,
  dotView: Int = 0, dotColor: Int = color, hollow: Boolean = false, heading: Boolean = false,
) {
  setContentDescription(view, text)
  val paint = widgetPaint(context, size, R.font.bricolage_800, widgetInk(view, context, color))
  val ink = Rect()
  paint.getTextBounds(text, 0, text.length, ink)
  val left = minOf(ink.left, 0)
  val lineHeight = paint.textSize * if (heading) 1.1f else 0.86f
  val lineBaseline = (lineHeight - paint.ascent() - paint.descent()) / 2f
  val top = minOf(ink.top.toFloat(), -lineBaseline)
  val track = tracking(paint, text)
  val right = maxOf(ink.right + track * (text.length - 1).coerceAtLeast(0), paint.measureText(text) + track * text.length)
  val bottom = maxOf(ink.bottom.toFloat(), lineHeight - lineBaseline)
  val baseline = -top
  val height = bottom - top
  val bitmap = widgetBitmap(context, right - left, height)
  val canvas = Canvas(bitmap)
  if (track == 0f) {
    canvas.drawText(text, -left.toFloat(), baseline, paint)
  } else {
    var x = -left.toFloat()
    for (i in text.indices) {
      canvas.drawText(text, i, i + 1, x, baseline, paint)
      x += paint.measureText(text, i, i + 1) + track
    }
  }
  setImageViewBitmap(view, bitmap)
  if (dotView == 0) return

  val diameter = paint.textSize * when {
    text.isEmpty() -> 0.56f
    size < 44f -> 0.34f
    else -> 0.264f
  }
  val gap = if (text.isEmpty()) 0f else paint.textSize * (if (size < 44f) 0.08f else 0.046f)
  val mark = widgetBitmap(context, diameter + gap, height)
  paint.color = widgetInk(dotView, context, dotColor)
  paint.style = if (hollow) Paint.Style.STROKE else Paint.Style.FILL
  paint.strokeWidth = 3f * context.resources.displayMetrics.density
  val radius = diameter / 2f
  Canvas(mark).drawCircle(gap + radius, baseline - radius, radius - if (hollow) paint.strokeWidth / 2f else 0f, paint)
  setImageViewBitmap(dotView, mark)
}

/** Keep widget captions accessible and use the same shipped Hanken weights in every launcher. */
internal fun RemoteViews.drawWidgetLabel(
  view: Int, context: Context, text: String?, color: Int = R.color.ohcal_widget_ink_2,
  font: Int = R.font.hanken_700, size: Float = 13f, width: Int = 240, line: Float = 16f,
  mark: Int? = null, secondary: String? = null, markers: List<Int> = emptyList(),
) {
  setViewVisibility(view, if (text == null) View.GONE else View.VISIBLE)
  if (text == null) return
  setContentDescription(view, listOfNotNull(text, secondary).joinToString("\n"))
  val density = context.resources.displayMetrics.density
  val ink = if (mark == null && markers.isEmpty()) widgetInk(view, context, color) else {
    if (Build.VERSION.SDK_INT >= 31) setColorStateList(view, "setImageTintList", null)
    context.getColor(color)
  }
  val paint = widgetPaint(context, size, font, ink)
  val below = secondary?.let { widgetPaint(context, 13f, R.font.hanken_600, ink) }
  val inset = if (mark == null) 0f else 15f * density
  val pageWidth = (width * density - inset).coerceAtLeast(1f)
  val label = TextUtils.ellipsize(text, paint, pageWidth, TextUtils.TruncateAt.END).toString()
  val second = secondary?.let { TextUtils.ellipsize(it, below!!, pageWidth, TextUtils.TruncateAt.END).toString() }
  val height = maxOf(line * density, line * paint.textSize / size)
  val marksWidth = (markers.size * 6f - 2f).coerceAtLeast(0f) * density
  val bodyWidth = maxOf(paint.measureText(label), if (second == null) 0f else below!!.measureText(second), marksWidth)
  val bitmap = widgetBitmap(context, inset + bodyWidth,
    height * (if (second == null) 1 else 2) + if (markers.isEmpty()) 0f else 6f * density)
  val canvas = Canvas(bitmap)
  val baseline = (height - paint.ascent() - paint.descent()) / 2f
  canvas.drawText(label, inset + if (markers.isEmpty()) 0f else (bodyWidth - paint.measureText(label)) / 2f, baseline, paint)
  if (second != null) canvas.drawText(second, inset, height + (height - below!!.ascent() - below.descent()) / 2f, below)
  if (mark != null) {
    paint.color = mark
    canvas.drawRoundRect(0f, (height - 8f * density) / 2f, 8f * density, (height + 8f * density) / 2f,
      2f * density, 2f * density, paint)
  }
  for ((index, colorValue) in markers.withIndex()) {
    paint.color = colorValue
    val x = (bodyWidth - marksWidth) / 2f + index * 6f * density
    canvas.drawRoundRect(x, height, x + 4f * density, height + 4f * density, density, density, paint)
  }
  setImageViewBitmap(view, bitmap)
}
