#if OHCAL_WIDGETS
import AppIntents
import SwiftUI
import WidgetKit

private enum CalendarFace: String {
  case next, today, week, month

  var name: String {
    switch self {
    case .next: return WidgetWords.text("Next", "Als Nächstes")
    default: return CalendarWords.widget(rawValue)
    }
  }

  var families: [WidgetFamily] {
    switch self {
    case .next: return [.systemSmall]
    case .today, .week: return [.systemMedium]
    case .month: return [.systemSmall, .systemLarge]
    }
  }
}

private struct CalendarEntry: TimelineEntry {
  let date: Date
  let accountTag: String?

  func presentation() -> CalendarFaceData {
    let copy = accountTag.flatMap { CalendarStore.widgetPresentation(accountTag: $0) }
    return CalendarFaceData(date: date, data: copy?.data, link: copy?.link)
  }
}

private struct CalendarFaceData {
  let date: Date
  let data: CalendarWidgetData?
  let link: URL?

  var calendar: Calendar {
    var value = Calendar.current
    if let zone = data?.zone, let timeZone = TimeZone(identifier: zone) { value.timeZone = timeZone }
    return value
  }

  var day: Date { calendar.startOfDay(for: date) }
  var next: CalendarWidgetData.Event? {
    let now = date.timeIntervalSince1970 * 1000
    return data?.events.first { Double($0.begins) > now }
  }
  var remaining: [CalendarWidgetData.Event] {
    guard let next = calendar.date(byAdding: .day, value: 1, to: day) else { return [] }
    let now = date.timeIntervalSince1970 * 1000
    let end = next.timeIntervalSince1970 * 1000
    return (data?.events ?? []).filter { Double($0.ends ?? $0.begins) > now && Double($0.begins) < end }
  }
}

private func calendarTimeline(_ entry: CalendarEntry) -> Timeline<CalendarEntry> {
  let now = entry.date
  let appearance = entry.presentation()
  let next = appearance.calendar.date(byAdding: .day, value: 1, to: appearance.day) ?? now.addingTimeInterval(86400)
  let edges = appearance.data?.events.flatMap { event in
    [event.begins, event.ends, event.call ? event.begins - 600_000 : nil].compactMap { $0 }
  } ?? []
  let nextEvent = edges.map { Date(timeIntervalSince1970: Double($0) / 1000) }.filter { $0 > now }.min()
  return Timeline(entries: [entry], policy: .after(min(next, nextEvent ?? next)))
}

@available(iOS 17.0, *)
private struct AccountCalendarTimeline: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> CalendarEntry { CalendarEntry(date: Date(), accountTag: nil) }

  func snapshot(for configuration: PhoneWidgetConfiguration, in context: Context) async -> CalendarEntry {
    return CalendarEntry(date: Date(), accountTag: context.isPreview ? nil : configuration.account?.id)
  }

  func timeline(for configuration: PhoneWidgetConfiguration, in context: Context) async -> Timeline<CalendarEntry> {
    calendarTimeline(await snapshot(for: configuration, in: context))
  }
}

private struct CalendarTile: View {
  @Environment(\.redactionReasons) private var redaction
  @Environment(\.colorScheme) private var scheme
  @Environment(\.widgetFamily) private var family
  let entry: CalendarFaceData
  let face: CalendarFace

  private var hot: Color { WidgetWords.calendarHot(scheme) }
  private var calendar: Calendar { entry.calendar }
  private var events: [CalendarWidgetData.Event] { redaction.isEmpty ? entry.remaining : [] }
  private var mark: Int { redaction.isEmpty ? entry.data?.waiting ?? 0 : 0 }

  var body: some View {
    WidgetPaper(scheme: scheme) {
      switch face {
      case .next: VStack(alignment: .leading, spacing: 5) {
        heading(44)
        dayLine.privacySensitive()
        if events.isEmpty {
          if entry.data != nil && redaction.isEmpty { nothing.privacySensitive() }
        } else {
          ViewThatFits(in: .vertical) {
            VStack(alignment: .leading, spacing: 4) {
              ForEach(Array(events.prefix(2).enumerated()), id: \.offset) { _, event in eventRow(event, compact: true) }
            }
            eventRow(events[0], compact: true)
          }.privacySensitive()
        }
      }
      case .today: HStack(alignment: .top, spacing: 12) {
        VStack(alignment: .leading, spacing: 6) { heading(56); waiting.privacySensitive() }
        VStack(alignment: .leading, spacing: 4) {
          dayLine
          let candidates = Array(events.prefix(3))
          let firstJoin = CalendarWidgetData.firstJoin(in: candidates, from: entry.link, at: entry.date.timeIntervalSince1970 * 1000)
          let visible = events.count > 3 && firstJoin != nil ? Array(candidates.prefix(2)) : candidates
          let join = firstJoin.flatMap { visible.indices.contains($0.index) ? $0 : nil }
          ForEach(Array(visible.enumerated()), id: \.offset) { index, event in
            eventLink(event, join: index == join?.index ? join?.url : nil, joinUnder: true)
          }
          if events.count > visible.count { Text("+\(events.count - visible.count)").font(WidgetType.regular()) }
          else if events.isEmpty && entry.data != nil && redaction.isEmpty {
            nothing
            if let event = entry.next { eventLink(event, join: nil) }
          }
        }.privacySensitive()
      }
      case .week: VStack(alignment: .leading, spacing: 5) {
        week
        HStack {
          if let event = events.first ?? entry.next { eventLink(event, join: event.joinDestination(from: entry.link, at: entry.date.timeIntervalSince1970 * 1000)) }
          Spacer(minLength: 0)
          waiting
        }.privacySensitive()
      }
      case .month: month
      }
    }
    .widgetURL(redaction.isEmpty
      ? (face == .month ? monthLink :
        face == .next ? events.first.flatMap(linkForEvent) ?? dateLink(entry.date) : dateLink(entry.date))
      : nil)
  }

  private func heading(_ size: CGFloat) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(stamp(entry.date, "EEEE")).font(WidgetType.bold()).foregroundStyle(.secondary)
      HStack(alignment: .bottom, spacing: 3) {
        Text(calendar.component(.day, from: entry.date).formatted())
          .font(.custom("BricolageGrotesque-ExtraBold", size: size, relativeTo: .title)).tracking(-2)
        Circle().fill(hot).frame(width: size * 0.264, height: size * 0.264).padding(.bottom, size * 0.16)
      }.accessibilityElement(children: .combine)
    }.unredacted()
  }

  private var dayLine: some View {
    GeometryReader { proxy in
      let width = proxy.size.width
      let hour = CGFloat(calendar.component(.hour, from: entry.date))
      let minute = CGFloat(calendar.component(.minute, from: entry.date))
      let position = min(1, max(0, (hour + minute / 60 - 7) / 15))
      ZStack(alignment: .leading) {
        Capsule().fill(.secondary.opacity(0.28)).frame(height: 2)
        Capsule().fill(.primary).frame(width: width * position, height: 4)
        ForEach(Array(events.enumerated()), id: \.offset) { _, event in
          let start = markerPosition(event.begins)
          let end = markerPosition(event.ends ?? event.begins)
          Capsule().fill(calendarColour(event.hue)).frame(width: max(4, width * (end - start)), height: 8)
            .offset(x: min(max(0, width - 4), width * start))
        }
        Circle().fill(hot).overlay { Circle().strokeBorder(.background, lineWidth: 2) }
          .frame(width: 14, height: 14).offset(x: min(max(0, width - 14), max(0, width * position - 7)))
      }
    }.frame(height: 16).accessibilityHidden(true)
  }

  private func markerPosition(_ stamp: Int64) -> CGFloat {
    let date = Date(timeIntervalSince1970: Double(stamp) / 1000)
    let hour = CGFloat(calendar.component(.hour, from: date))
    let minute = CGFloat(calendar.component(.minute, from: date))
    return min(1, max(0, (hour + minute / 60 - 7) / 15))
  }

  private var nothing: some View {
    Text(WidgetWords.text("Nothing more today", "Heute nichts mehr"))
      .font(WidgetType.regular()).foregroundStyle(.secondary).lineLimit(1)
  }

  @ViewBuilder private var waiting: some View {
    if mark > 0 {
      if let destination = entry.link?.appendingPathComponent("invitations") {
        Link(destination: destination) {
          HStack(spacing: 4) {
            Circle().fill(hot).frame(width: 6, height: 6).accessibilityHidden(true)
            Text(WidgetWords.text("\(mark) to answer", "\(mark) zu beantworten"))
              .font(WidgetType.bold()).lineLimit(1)
          }
        }
      }
    }
  }

  private var monthLink: URL? {
    let date = calendar.dateComponents([.year, .month], from: entry.date)
    guard let year = date.year, let month = date.month else { return nil }
    return entry.link?.appendingPathComponent(String(format: "m%04d-%02d-01", year, month))
  }

  private func calendarColour(_ hue: Int?) -> Color {
    guard let hue = hue else { return .secondary }
    return Color(hue: Double(hue) / 360, saturation: scheme == .dark ? 0.50 : 0.67,
                 brightness: scheme == .dark ? 0.92 : 0.62)
  }

  private func dateLink(_ date: Date) -> URL? {
    let day = calendar.dateComponents([.year, .month, .day], from: date)
    guard let year = day.year, let month = day.month, let dayNumber = day.day else { return nil }
    return entry.link?.appendingPathComponent(String(format: "d%04d-%02d-%02d", year, month, dayNumber))
  }

  private func linkForEvent(_ event: CalendarWidgetData.Event) -> URL? {
    event.destination(from: entry.link, action: "e")
  }

  private func eventLink(_ event: CalendarWidgetData.Event, join: URL?, joinUnder: Bool = false) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack {
        if let url = linkForEvent(event) { Link(destination: url) { eventRow(event) } }
        else { eventRow(event) }
        if !joinUnder, let join = join { joinButton(join) }
      }.frame(minHeight: joinUnder ? 20 : nil)
      if joinUnder, let join = join { joinButton(join).padding(.leading, 53) }
    }
  }

  private func joinButton(_ url: URL) -> some View {
    Link(destination: url) {
      Text(WidgetWords.text("Join", "Teilnehmen"))
        .font(WidgetType.bold()).lineLimit(1)
        .padding(.horizontal, 10).frame(height: 24)
        .foregroundStyle(.background).background(.primary, in: Capsule())
    }
  }

  private func eventRow(_ event: CalendarWidgetData.Event, compact: Bool = false) -> some View {
    let start = Date(timeIntervalSince1970: Double(event.begins) / 1000)
    let isNow = start <= entry.date
    let time = stamp(start, "j:mm", localized: true)
    let when = isNow ? CalendarWords.widget("now") :
      calendar.isDate(start, inSameDayAs: entry.date) ? time : stamp(start, "EEE") + " " + time
    let title = event.title ?? WidgetWords.text(event.busy ? "Busy" : "Event", event.busy ? "Belegt" : "Termin")
    return VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 5) {
        RoundedRectangle(cornerRadius: 2).fill(calendarColour(event.hue)).frame(width: 8, height: 8).accessibilityHidden(true)
        if !compact {
          Text(when).font(isNow ? WidgetType.bold() : WidgetType.regular())
            .foregroundStyle(isNow ? hot : .secondary).lineLimit(1)
        }
        Text(title).font(WidgetType.semibold()).lineLimit(1)
      }
      if compact {
        let until = event.ends.map { stamp(Date(timeIntervalSince1970: Double($0) / 1000), "j:mm", localized: true) }
        Text(isNow && until != nil ? WidgetWords.text("until \(until!)", "bis \(until!)") : when)
          .font(isNow ? WidgetType.bold() : WidgetType.regular())
          .foregroundStyle(isNow ? hot : .secondary)
      }
    }
  }

  private var week: some View {
    let weekday = calendar.component(.weekday, from: entry.day)
    let distance = (weekday - calendar.firstWeekday + 7) % 7
    return HStack(spacing: 4) {
      ForEach(0..<7, id: \.self) { offset in
        if let date = calendar.date(byAdding: .day, value: offset - distance, to: entry.day) {
          let today = offset == distance
          let day = calendar.component(.day, from: date)
          let cell = VStack(spacing: 3) {
            Text(stamp(date, "EEEEE")).font(WidgetType.regular())
            Text("\(day)").font(today ? WidgetType.bold(16) : WidgetType.semibold(16))
              .foregroundStyle(today ? (scheme == .dark ? WidgetWords.onHot : .white) : .primary)
              .frame(width: 23, height: 23)
              .background { if today { Circle().fill(hot) } }
            weekStroke(date, today: today).privacySensitive()
          }.frame(maxWidth: .infinity)
          if let url = dateLink(date), redaction.isEmpty { Link(destination: url) { cell } }
          else { cell }
        }
      }
    }
  }

  private func weekStroke(_ date: Date, today: Bool) -> some View {
    let start = calendar.startOfDay(for: date)
    let end = calendar.date(byAdding: .day, value: 1, to: start) ?? start.addingTimeInterval(86400)
    let span = end.timeIntervalSince(start)
    let height: CGFloat = 80
    let marks = redaction.isEmpty ? entry.data.map { data in
      data.week ?? data.events.map { CalWeekMark(begins: $0.begins, ends: $0.ends, hue: $0.hue) }
    } ?? [] : []
    let dayStart = start.timeIntervalSince1970 * 1000
    let dayEnd = end.timeIntervalSince1970 * 1000
    func point(_ millis: Int64) -> CGFloat {
      CGFloat(min(1, max(0, Date(timeIntervalSince1970: Double(millis) / 1000).timeIntervalSince(start) / span)))
    }
    return ZStack(alignment: .top) {
      Capsule().fill(Color.secondary.opacity(0.22)).frame(width: 8)
      ForEach(Array(marks.filter { mark in
        Double(mark.begins) < dayEnd &&
          (Double(mark.begins) >= dayStart || Double(mark.ends ?? mark.begins) > dayStart)
      }.enumerated()), id: \.offset) { _, mark in
        let top = point(mark.begins)
        let bottom = point(mark.ends ?? mark.begins)
        Capsule().fill(calendarColour(mark.hue)).frame(width: 8, height: max(3, height * (bottom - top)))
          .offset(y: height * top)
      }
      if today {
        Circle().fill(hot).frame(width: 10, height: 10)
          .offset(y: (height - 10) * point(Int64(entry.date.timeIntervalSince1970 * 1000)))
      }
    }.frame(width: 12, height: height).clipped()
  }

  private var month: some View {
    let first = calendar.dateInterval(of: .month, for: entry.date)?.start ?? entry.day
    let offset = (calendar.component(.weekday, from: first) - calendar.firstWeekday + 7) % 7
    let last = calendar.range(of: .day, in: .month, for: entry.day)?.count ?? 31
    let today = calendar.component(.day, from: entry.day)
    return VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 3) {
        Text(stamp(entry.date, "LLLL")).font(.custom("BricolageGrotesque-ExtraBold", size: 20, relativeTo: .headline))
        Circle().fill(hot).frame(width: 5, height: 5).padding(.top, 10)
        if family == .systemLarge {
          Spacer(minLength: 4)
          waiting
        }
      }
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 0) {
        ForEach(0..<7, id: \.self) { index in
          let weekday = (index + calendar.firstWeekday - 1) % 7
          Text(calendar.veryShortStandaloneWeekdaySymbols[weekday])
            .font(WidgetType.regular(family == .systemLarge ? 13 : 12)).foregroundStyle(.secondary)
        }
        ForEach(0..<(offset + last), id: \.self) { index in
          let day = index - offset + 1
          let date = calendar.date(byAdding: .day, value: day - 1, to: first)
          let cell = VStack(spacing: 1) {
            let size: CGFloat = family == .systemLarge ? 13 : 12
            let hasMark = date.map(marked) == true || day == today
            Text(day > 0 ? "\(day)" : "")
              .font(hasMark ? WidgetType.bold(size) : family == .systemLarge ? WidgetType.semibold(size) : WidgetType.regular(size))
              .foregroundStyle(day == today ? (scheme == .dark ? WidgetWords.onHot : .white) : .primary)
              .padding(.horizontal, 2)
              .background { if day == today { Circle().fill(hot) } }
            if family == .systemLarge {
              HStack(spacing: 2) {
                ForEach(date.map(dayColours) ?? [], id: \.self) { hue in
                  RoundedRectangle(cornerRadius: 1).fill(calendarColour(hue)).frame(width: 4, height: 4)
                }
              }.frame(height: 4)
            }
          }.frame(maxWidth: .infinity, minHeight: family == .systemLarge ? 26 : 13)
          if family == .systemLarge, day > 0, redaction.isEmpty, let url = date.flatMap(dateLink) {
            Link(destination: url) { cell }
          } else { cell }
        }
      }.privacySensitive()
      if family == .systemLarge, let event = entry.remaining.first ?? entry.next {
        eventLink(event, join: event.joinDestination(from: entry.link, at: entry.date.timeIntervalSince1970 * 1000)).privacySensitive()
      }
    }
  }

  private func marked(_ date: Date) -> Bool {
    guard redaction.isEmpty, let data = entry.data, calendar.component(.month, from: date) == data.month,
          calendar.component(.year, from: date) == data.year else { return false }
    return data.marked.contains(calendar.component(.day, from: date))
  }

  private func dayColours(_ date: Date) -> [Int] {
    guard marked(date) else { return [] }
    let day = calendar.component(.day, from: date)
    return entry.data?.colours?.first(where: { $0.day == day })?.hues ?? []
  }

  private func stamp(_ date: Date, _ pattern: String, localized: Bool = false) -> String {
    let formatter = DateFormatter()
    formatter.locale = WidgetWords.locale
    formatter.timeZone = calendar.timeZone
    if localized { formatter.setLocalizedDateFormatFromTemplate(pattern) }
    else { formatter.dateFormat = pattern }
    return formatter.string(from: date)
  }
}

private struct CalendarWidgetContent: View {
  let entry: CalendarEntry
  let face: CalendarFace

  var body: some View { CalendarTile(entry: entry.presentation(), face: face) }
}

private struct CalendarWidget: Widget {
  let face: CalendarFace

  init() { face = .next }
  init(face: CalendarFace) { self.face = face }

  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: "ohcal.\(face.rawValue)", intent: PhoneWidgetConfiguration.self,
                           provider: AccountCalendarTimeline()) { CalendarWidgetContent(entry: $0, face: face) }
      .configurationDisplayName(face.name).supportedFamilies(face.families)
  }
}

@main struct OhcalWidgets: WidgetBundle {
  var body: some Widget {
    CalendarWidget(face: .next)
    CalendarWidget(face: .today)
    CalendarWidget(face: .week)
    CalendarWidget(face: .month)
  }
}
#if DEBUG
struct CalendarRowPreviews: PreviewProvider {
  static var previews: some View {
    let now: Int64 = 1_794_304_800_000
    let events = [
      CalendarWidgetData.Event(begins: now - 60_000, ends: now + 300_000, busy: false,
                               slot: 0, id: "current", title: "Studio meeting", hue: 243, call: true),
      CalendarWidgetData.Event(begins: now + 300_000, ends: now + 1_800_000, busy: false,
                               slot: 1, id: "next", title: "Nächste Besprechung", hue: 153, call: true),
    ]
    let record = CalendarWidgetData(accountTag: "preview", writtenAt: now, zone: "UTC", events: events,
                                    month: 11, year: 2026, marked: [], colours: nil, waiting: 2, week: nil)
    let entry = CalendarFaceData(date: Date(timeIntervalSince1970: Double(now) / 1000), data: record,
                                 link: URL(string: "ohcal://calendar-widget/preview"))
    return Group {
      CalendarTile(entry: entry, face: .today).previewContext(WidgetPreviewContext(family: .systemMedium))
      CalendarTile(entry: entry, face: .next).previewContext(WidgetPreviewContext(family: .systemSmall))
      CalendarTile(entry: entry, face: .month).previewContext(WidgetPreviewContext(family: .systemLarge))
    }
  }
}
#endif
#endif
