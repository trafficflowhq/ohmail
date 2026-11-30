package app.ohmail.calendar

import java.time.Instant
import java.util.TimeZone

fun main() {
  val zone = TimeZone.getTimeZone("UTC")
  fun at(time: String) = Instant.parse("2026-11-23T${time}:00Z").toEpochMilli()
  fun event(id: String, start: String, end: String, call: Boolean = false) =
    SnapEvent(id, Label("event", null), at(start), at(end), false, false, WidgetEvent(null, id, call))
  val now = at("10:30")
  val events = listOf(
    event("finished", "09:00", "10:30"),
    event("appointment", "10:00", "11:00"),
    event("call", "10:15", "11:15", call = true),
    event("later", "11:00", "11:30"),
  )
  val day = SnapDay(2026, NoticeDate(11, 23, 1), events, 0)
  val snapshot = Snapshot("fixture", now, zone.id, emptyList(), listOf(day), SnapMonth(2026, 11, emptyList()), 0, null)
  val tile = WidgetModel.today(snapshot, now, zone, limit = 2)
  check(tile.rows.map { it.eventId } == listOf("appointment", "call")) {
    "Today should show both ongoing events when two rows fit, including the call"
  }
  val call = tile.rows[1]
  check(call.now && call.untilMs == at("11:15") && call.widget?.call == true)
  check(tile.more == 1)
  check(WidgetModel.today(snapshot, now, zone).rows.last().eventId == "later")
  check(WidgetModel.next(snapshot, now, zone).on?.eventId == "appointment")
  val tomorrow = day.copy(date = NoticeDate(11, 24, 2), events = listOf(
    events.last().copy(startMs = at("11:00") + 86_400_000, endMs = at("11:30") + 86_400_000),
  ))
  val finished = WidgetModel.today(snapshot.copy(days = listOf(day, tomorrow)), at("12:00"), zone)
  check(finished.rows.isEmpty() && finished.emptyDay == WidgetModel.EmptyDay.FINISHED)
  check(finished.afterToday?.eventId == "later")
  val free = WidgetModel.today(snapshot.copy(days = listOf(tomorrow)), at("12:00"), zone)
  check(free.emptyDay == WidgetModel.EmptyDay.FREE && free.afterToday?.eventId == "later")
  check(tile.emptyDay == null && WidgetModel.today(null, now, zone).emptyDay == null)
  val shortFinished = WidgetModel.shortToday(snapshot.copy(days = listOf(day, tomorrow)), at("12:00"), zone)
  check(shortFinished.emptyDay == WidgetModel.EmptyDay.FINISHED && shortFinished.event == finished.afterToday) {
    "Compact Today should say the day finished and still link to tomorrow's event"
  }
  val shortFree = WidgetModel.shortToday(snapshot.copy(days = listOf(tomorrow)), at("12:00"), zone)
  check(shortFree.emptyDay == WidgetModel.EmptyDay.FREE && shortFree.event == free.afterToday)
  val shortActive = WidgetModel.shortToday(snapshot, now, zone)
  check(shortActive.emptyDay == null && shortActive.event?.eventId == "appointment")
  val shortPrivate = WidgetModel.shortToday(null, now, zone)
  check(shortPrivate.emptyDay == null && shortPrivate.event == null)
  println("Today keeps overlapping appointments and calls in order within the visible rows")
}
