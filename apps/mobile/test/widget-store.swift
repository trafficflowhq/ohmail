import Foundation

@main struct WidgetStoreTests {
  static func main() throws {
    let files = FileManager.default
    let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    defer { try? files.removeItem(at: root) }
    let directories = ["app-group", "private"].map { root.appendingPathComponent($0, isDirectory: true) }
    for directory in directories {
      try files.createDirectory(at: directory, withIntermediateDirectories: true)
    }
    let shared = directories[0].appendingPathComponent("snapshot")
    let local = directories[1].appendingPathComponent("snapshot")
    let a = "p0000001"
    let b = "p0000002"
    let renderA = { MailWidgetStore.presentation(shared: shared, allowDetails: true, accountTag: widgetAccountTag(a)) }
    let quiet = #"{"unread":1,"waiting":0,"later":0,"rows":[{"id":"example","at":10000,"squares":"u"}],"answers":[]}"#

    precondition(MailWidgetStore.write(a, quiet, shared: shared, local: local))
    let first = MailWidgetStore.presentation(shared: shared)
    precondition(first?.data.accountTag == widgetAccountTag(a))
    precondition(first?.data.rows.first?.details == nil)
    precondition(renderA() != nil)
    let preference = directories[0].deletingLastPathComponent().appendingPathComponent(WidgetAccounts.appLockFile)
    try files.createDirectory(at: preference.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data([1]).write(to: preference, options: .atomic)
    precondition(renderA() == nil)
    try Data([0]).write(to: preference, options: .atomic)
    precondition(renderA() != nil)
    precondition(MailWidgetStore.target(a, first!.id.uuidString, "r0", shared: shared, local: local) == "example")
    let previous = first!.data.accountTag
    let letter = "r:" + first!.data.rows[0].id!
    let replacement = quiet.replacingOccurrences(of: "example", with: "another")
    precondition(MailWidgetStore.write(a, replacement, shared: shared, local: local))
    precondition(MailWidgetStore.target(a, previous, letter, shared: shared, local: local) == "example")
    for _ in 0..<5 { precondition(MailWidgetStore.write(a, replacement, shared: shared, local: local)) }
    precondition(MailWidgetStore.target(a, previous, letter, shared: shared, local: local) == "example", "A visible link must survive repeated publication")
    precondition(MailWidgetStore.target(b, previous, letter, shared: shared, local: local) == nil)
    precondition(MailWidgetStore.target(a, previous, "r:extra?field", shared: shared, local: local) == nil)
    try Data([1]).write(to: preference, options: .atomic)
    precondition(MailWidgetStore.target(a, previous, letter, shared: shared, local: local) == nil)
    try Data([0]).write(to: preference, options: .atomic)

    let failedClear = MailWidgetStore.clear(shared: shared, local: local) { path in
      if path == shared { throw CocoaError(.fileWriteNoPermission) }
      try files.removeItem(at: path)
    }
    precondition(!failedClear)
    precondition(files.fileExists(atPath: shared.path))
    precondition(MailWidgetStore.presentation(shared: shared) == nil)
    precondition(renderA() == nil)
    precondition(MailWidgetStore.target(a, previous, letter, shared: shared, local: local) == nil)

    precondition(MailWidgetStore.write(a, quiet, shared: shared, local: local))
    precondition(MailWidgetStore.presentation(shared: shared)?.id != first?.id)
    precondition(MailWidgetStore.clear(shared: shared, local: local, removeItem: files.removeItem(at:)))
    precondition(MailWidgetStore.presentation(shared: shared) == nil)
    precondition(!files.fileExists(atPath: shared.path) && !files.fileExists(atPath: local.path))

    precondition(MailWidgetStore.write(b, quiet, shared: shared, local: local))
    precondition(MailWidgetStore.presentation(shared: shared)?.data.accountTag == widgetAccountTag(b))
    precondition(renderA() == nil)
    precondition(MailWidgetStore.presentation(shared: shared)?.data.accountTag != first?.data.accountTag)
    let open = #"{"unread":1,"waiting":0,"later":0,"rows":[{"id":"example","at":10000,"squares":"u","details":{"sender":"A person","subject":"A letter"}}],"answers":[]}"#
    precondition(MailWidgetStore.write(a, open, shared: shared, local: local))
    precondition(MailWidgetStore.presentation(shared: shared, allowDetails: true)?.data.rows.first?.details == nil)
    precondition(MailWidgetStore.write(a, open, shared: shared, local: local, allowDetails: true))
    precondition(MailWidgetStore.presentation(shared: shared, allowDetails: true)?.data.rows.first?.details?.subject == "A letter")
    precondition(MailWidgetStore.presentation(shared: shared)?.data.rows.first?.details == nil)
    let code = open.replacingOccurrences(of: "A letter", with: "Sign in with 269417")
    precondition(!MailWidgetStore.write(a, code, shared: shared, local: local, allowDetails: true))
    checkTodayHistory()
    checkFirstVisibleJoin()
    try denseCalendar()
    try calendarProtectedData(at: directories[0], pairing: a)
    print("Mail widget files passed publication, failed erase, republish, sign-out and account separation")
  }

  static func calendarProtectedData(at group: URL, pairing: String) throws {
    let record = #"{"v":1,"scope":"fixture","writtenAt":0,"zone":"UTC","alerts":[],"days":[],"month":{"year":2026,"month":11,"marked":[]},"toAnswer":0,"summary":null}"#
    let snapshot = CalendarRecord.read(Data(record.utf8))!
    let generation = UUID().uuidString.lowercased()
    let active = CalendarStore.Active(generation: .init(pairing: pairing, id: generation), snapshot: snapshot)
    let marker = group.appendingPathComponent("ohcal-widget-generation")
    let visibility = group.appendingPathComponent("calendar-widget-visible")
    let projection = group.appendingPathComponent("calendar-widget-data")
    try Data(generation.utf8).write(to: marker)
    try Data(generation.utf8).write(to: visibility)
    precondition(!CalendarStore.restoreWidgetProjection(active, in: group, appLocked: true))
    precondition(CalendarStore.restoreWidgetProjection(active, in: group, appLocked: false))
    precondition(!CalendarStore.restoreWidgetProjection(active, in: group, appLocked: false))
    try FileManager.default.removeItem(at: projection)
    try Data("revoked".utf8).write(to: visibility)
    precondition(!CalendarStore.restoreWidgetProjection(active, in: group, appLocked: false))
    precondition(!FileManager.default.fileExists(atPath: projection.path))
    let base = URL(string: "ohcal://calendar-widget/" + widgetAccountTag(pairing))!
    let event = CalendarWidgetData.Event(begins: 100, ends: 150, busy: false, slot: 0, id: "kept", title: nil, hue: nil, call: true)
    let oldLink = event.destination(from: base, action: "e")!
    let selection = oldLink.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    for _ in 0..<5 {
      let later = UUID().uuidString.lowercased()
      try Data(later.utf8).write(to: marker)
      try Data(later.utf8).write(to: visibility)
    }
    precondition(CalendarStore.widgetEvent(pairing, selection)?.id == "kept")
    precondition(CalendarStore.widgetEvent(pairing, selection)?.start == 100)
    precondition(CalendarStore.widgetEvent("p0000002", selection) == nil)
    let busy = CalendarWidgetData.Event(begins: 100, ends: 150, busy: true, slot: 0, id: nil, title: nil, hue: nil, call: false)
    precondition(busy.destination(from: base, action: "e") == nil)
  }

  static func checkTodayHistory() {
    let format = ISO8601DateFormatter()
    func date(_ dayAndTime: String) -> Date { format.date(from: "2026-11-\(dayAndTime):00Z")! }
    func millis(_ dayAndTime: String) -> Int64 { Int64(date(dayAndTime).timeIntervalSince1970 * 1000) }
    func event(_ slot: Int, _ start: String, _ end: String?) -> CalendarWidgetData.Event {
      .init(begins: millis(start), ends: end.map(millis), busy: false, slot: slot,
            id: nil, title: nil, hue: 120, call: false)
    }
    let events = [
      event(0, "22T10:00", "22T11:00"),
      event(1, "23T08:00", "23T09:00"),
      event(2, "23T09:30", nil),
      event(3, "24T08:00", "24T09:00"),
    ]
    let record = CalendarWidgetData(accountTag: "fixture", writtenAt: millis("23T09:00"), zone: "Europe/Zurich",
                                    events: events, month: 11, year: 2026, marked: [], colours: nil, waiting: 0, week: nil)
    let today = CalendarFaceData(date: date("23T09:30"), data: record, link: nil)
    precondition(today.dayLineEvents.map(\.slot) == [1, 2], "The line should keep today's finished events")
    precondition(today.remaining.isEmpty && today.next?.slot == 3, "Only the next day's event should appear as a row")
    precondition(today.todayCaption(german: false) == "Nothing more today.")
    precondition(today.todayCaption(german: true) == "Heute nichts mehr.")
    let freeDay = CalendarFaceData(date: date("25T09:30"), data: record, link: nil)
    precondition(freeDay.dayLineEvents.isEmpty)
    precondition(freeDay.todayCaption(german: false) == "Nothing today.")
    precondition(freeDay.todayCaption(german: true) == "Heute nichts.")
    print("Today keeps finished events on the line and gives free days their own caption")
  }

  static func checkFirstVisibleJoin() {
    let base = URL(string: "ohcal://calendar-widget/fixture")!
    func event(_ id: String, _ start: Int64, _ end: Int64, busy: Bool = false) -> CalendarWidgetData.Event {
      .init(begins: start, ends: end, busy: busy, slot: 0, id: id, title: nil, hue: nil, call: true)
    }
    let now: Double = 1_000_000
    let events = [event("ended", 1, 900_000), event("private", 950_000, 1_100_000, busy: true),
                  event("current", 975_000, 1_100_000), event("overlapping", 1_000_000, 1_200_000)]
    let first = CalendarWidgetData.firstJoin(in: events, from: base, at: now)
    precondition(first?.index == 2 && first?.url.path.hasSuffix("/j/current/975000") == true)
    precondition(CalendarWidgetData.firstJoin(in: Array(events.prefix(2)), from: base, at: now) == nil)
    precondition(CalendarWidgetData.firstJoin(in: events, from: nil, at: now) == nil)
    let next = event("next", 1_600_000, 1_800_000)
    precondition(CalendarWidgetData.firstJoin(in: [next], from: base, at: now - 1) == nil)
    precondition(CalendarWidgetData.firstJoin(in: [next], from: base, at: now)?.index == 0)
    print("Today selects one eligible visible call and respects the ten-minute boundary")
  }

  static func denseCalendar() throws {
    let title = String(repeating: "ä", count: 80)
    let starts: Int64 = 1_798_000_000_000
    let events = (0..<36).map { slot in
      CalendarWidgetData.Event(begins: starts + Int64(slot * 600_000), ends: starts + Int64((slot + 1) * 600_000),
                              busy: false, slot: slot, id: "fixture-" + String(slot), title: title, hue: 120, call: true)
    }
    let week = (0..<65).map { index in
      CalWeekMark(begins: starts + Int64(index * 600_000), ends: starts + Int64((index + 1) * 600_000), hue: 120)
    }
    let colours = (1...31).map { CalMonth.MonthColour(day: $0, hues: [42, 120, 280]) }
    let dense = CalendarWidgetData(accountTag: widgetAccountTag("p0000001"), writtenAt: starts, zone: "Europe/Zurich",
                                   events: events, month: 11, year: 2026, marked: Array(1...31), colours: colours, waiting: 2, week: week)
    let full = try JSONEncoder().encode(dense)
    precondition(full.count > CalendarWidgetData.byteLimit)
    let bytes = try dense.encodeForWidget()
    precondition(bytes.count <= CalendarWidgetData.byteLimit)
    let read = try JSONDecoder().decode(CalendarWidgetData.self, from: bytes)
    precondition(read.events.map(\.slot) == events.map(\.slot))
    precondition(read.events.map(\.id) == events.map(\.id))
    precondition(read.events.allSatisfy { $0.title == nil && $0.call })
    precondition(read.waiting == dense.waiting)
    precondition(read.week == week)
    print("Dense calendar projection keeps dates, event slots and actions under the reader budget")
  }

}
