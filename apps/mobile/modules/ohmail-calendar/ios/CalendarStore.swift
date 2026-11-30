import Foundation

struct CalendarWidgetData: Codable {
  static let byteLimit = 8192

  func encodeForWidget() throws -> Data {
    let encoder = JSONEncoder()
    let open = try encoder.encode(self)
    if open.count <= Self.byteLimit { return open }
    let quiet = Self(
      accountTag: accountTag, writtenAt: writtenAt, zone: zone,
      events: events.map { Event(begins: $0.begins, ends: $0.ends, busy: $0.busy, slot: $0.slot, id: $0.id,
                                 title: nil, hue: $0.hue, call: $0.call) },
      month: month, year: year, marked: marked, colours: colours, waiting: waiting, week: week
    )
    var trimmed = quiet
    while true {
      let data = try encoder.encode(trimmed)
      if data.count <= Self.byteLimit { return data }
      guard !trimmed.events.isEmpty else { throw CocoaError(.fileWriteUnknown) }
      trimmed.events.removeLast()
    }
  }

  struct Event: Codable {
    let begins: Int64
    let ends: Int64?
    let busy: Bool
    let slot: Int
    let id: String?
    let title: String?
    let hue: Int?
    let call: Bool

    func joinDestination(from base: URL?, at now: Double) -> URL? {
      guard call, let ends = ends, now >= Double(begins) - 600_000, now <= Double(ends) else { return nil }
      return destination(from: base, action: "j")
    }

    func destination(from base: URL?, action: String) -> URL? {
      guard !busy, let base = base else { return nil }
      guard let id = id else { return base.appendingPathComponent("\(action)\(slot)") }
      guard isWidgetRouteID(id) else { return nil }
      return base.appendingPathComponent(action).appendingPathComponent(id).appendingPathComponent(String(begins))
    }
  }

  static func firstJoin(in events: [Event], from base: URL?, at now: Double) -> (index: Int, url: URL)? {
    for (index, event) in events.enumerated() {
      if let url = event.joinDestination(from: base, at: now) { return (index, url) }
    }
    return nil
  }

  let accountTag: String
  let writtenAt: Int64
  let zone: String
  var events: [Event]
  let month: Int
  let year: Int
  let marked: [Int]
  let colours: [CalMonth.MonthColour]?
  let waiting: Int
  let week: [CalWeekMark]?
}

struct CalendarFaceData {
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
  var dayLineEvents: [CalendarWidgetData.Event] {
    let start = day.timeIntervalSince1970 * 1000
    guard let tomorrow = calendar.date(byAdding: .day, value: 1, to: day) else { return [] }
    let end = tomorrow.timeIntervalSince1970 * 1000
    return (data?.events ?? []).filter { event in
      Double(event.begins) < end &&
        (Double(event.begins) >= start || Double(event.ends ?? event.begins) > start)
    }
  }

  func todayCaption(german: Bool) -> String {
    if dayLineEvents.isEmpty { return german ? "Heute nichts." : "Nothing today." }
    return german ? "Heute nichts mehr." : "Nothing more today."
  }
}

enum CalendarStore {
  static let dirName = "ohcal"
  static let liveName = "ohcal-live"
  static let rungName = "ohcal-rung"
  private static let widgetMarker = "calendar-widget-visible"
  private static let widgetFile = "calendar-widget-data"
  private static let generationFile = "ohcal-widget-generation"
  private static let cleanupFile = "ohcal-widget-cleanup"
  private static let routesFile = "calendar-widget-recent-routes"
  private static let revoked = "revoked"
  private static let lock = NSRecursiveLock()

  struct Generation: Equatable { let pairing: String; let id: String }
  struct Active { let generation: Generation; let snapshot: CalSnapshot }
  static func widgetEvent(_ pairing: String, _ selection: String) -> (id: String, start: Int64)? {
    let parts = selection.split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 4, parts[0] == widgetAccountTag(pairing), parts[1] == "e" || parts[1] == "j",
          let start = Int64(parts[3]), (0...8_640_000_000_000_000).contains(start), String(start) == parts[3] else { return nil }
    let id = String(parts[2])
    return isWidgetRouteID(id) ? (id, start) : nil
  }

  static func isInstance(_ text: String?) -> Bool {
    guard let text = text, text.utf8.count >= 7, text.utf8.count <= 31, text.first == "p" else { return false }
    return text.utf8.dropFirst().allSatisfy { (48...57).contains($0) || (97...122).contains($0) }
  }

  private static func generationID(_ value: String) -> String? {
    guard let id = UUID(uuidString: value), id.uuidString.lowercased() == value else { return nil }
    return value
  }

  private static func directory(_ root: URL?) -> URL? {
    guard let root = root else { return nil }
    var dir = root.appendingPathComponent(dirName, isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try dir.setResourceValues(values)
      return dir
    } catch { return nil }
  }

  private static func shared() -> URL? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "OhcalGroup") as? String, !group.isEmpty else { return nil }
    return directory(FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group))
  }

  private static func privateRecords() -> URL? {
    directory(FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first)
  }

  private static func read(_ url: URL, limit: Int) -> Data? {
    guard let values = try? url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]),
          values.isRegularFile == true, let size = values.fileSize, size <= limit else { return nil }
    return try? Data(contentsOf: url)
  }

  private static func marker(_ directory: URL?) -> String? {
    guard let path = directory?.appendingPathComponent(generationFile), let data = read(path, limit: 128) else { return nil }
    return String(data: data, encoding: .ascii)
  }

  private static func mark(_ directory: URL?, _ value: String, shared: Bool = false) -> Bool {
    guard let path = directory?.appendingPathComponent(generationFile), let data = value.data(using: .ascii) else { return false }
    do {
      let protection: Data.WritingOptions = shared ? .completeFileProtectionUntilFirstUserAuthentication : .completeFileProtection
      try data.write(to: path, options: [.atomic, protection])
      return marker(directory) == value
    } catch { return false }
  }

  private static func widgetGeneration(_ directory: URL) -> String? {
    guard let data = read(directory.appendingPathComponent(widgetMarker), limit: 128) else { return nil }
    return String(data: data, encoding: .ascii)
  }

  private static func markWidget(_ directory: URL, _ generation: String) -> Bool {
    let path = directory.appendingPathComponent(widgetMarker)
    do {
      try Data(generation.utf8).write(to: path, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      return true
    } catch {
      if generation == revoked {
        try? FileManager.default.removeItem(at: path)
        return widgetGeneration(directory) == nil
      }
      return false
    }
  }

  @discardableResult static func clearWidgetProjection() -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard let group = shared() else { return false }
    let fenced = markWidget(group, revoked)
    let erased = erase(group) { $0 == widgetFile }
    let routesErased = erase(privateRecords()) { $0 == routesFile }
    return fenced && erased && routesErased
  }

  static func restoreWidgetProjection() -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard let active = readLive(), let group = shared() else { return false }
    return restoreWidgetProjection(active, in: group, appLocked: WidgetAccounts.appLockEnabled())
  }

  static func restoreWidgetProjection(_ active: Active, in group: URL, appLocked: Bool) -> Bool {
    guard !appLocked, marker(group) == active.generation.id,
          widgetGeneration(group) == active.generation.id,
          read(group.appendingPathComponent(widgetFile), limit: CalendarWidgetData.byteLimit) == nil else { return false }
    do {
      try writeWidgetData(active.snapshot, pairing: active.generation.pairing, in: group)
      return true
    } catch { return false }
  }

  /// Read the projection and its opaque shortcut under the same publication marker.
  static func widgetPresentation(accountTag: String? = nil) -> (data: CalendarWidgetData, link: URL)? {
    guard !WidgetAccounts.appLockEnabled(), let directory = shared(), let before = marker(directory), generationID(before) != nil, widgetGeneration(directory) == before,
          let data = read(directory.appendingPathComponent(widgetFile), limit: CalendarWidgetData.byteLimit),
          let record = try? JSONDecoder().decode(CalendarWidgetData.self, from: data),
          accountTag == nil || accountTag == record.accountTag,
          let scheme = Bundle.main.object(forInfoDictionaryKey: "OhcalWidgetScheme") as? String,
          let link = URL(string: "\(scheme)://calendar-widget/\(widgetSelector(record, legacy: before))"),
          marker(directory) == before, widgetGeneration(directory) == before, !WidgetAccounts.appLockEnabled() else { return nil }
    return (record, link)
  }

  private static func widgetSelector(_ record: CalendarWidgetData, legacy: String) -> String {
    record.events.contains { !$0.busy && $0.id == nil } ? legacy : record.accountTag
  }

  private static func writeWidgetData(_ snapshot: CalSnapshot, pairing: String, in directory: URL) throws {
    let projection = CalendarWidgetData(
      accountTag: widgetAccountTag(pairing), writtenAt: snapshot.writtenAt, zone: snapshot.zone,
      events: snapshot.days.flatMap { $0.events }.enumerated().filter { !$0.element.allDay }.map { slot, event in
        .init(begins: event.startMs, ends: event.endMs, busy: event.label.word == "busy", slot: slot,
              id: event.label.word == "busy" ? nil : event.eventId, title: event.widget?.title, hue: event.widget?.hue, call: event.widget?.call == true)
      },
      month: snapshot.month.month, year: snapshot.month.year, marked: snapshot.month.marked, colours: snapshot.month.colours,
      waiting: snapshot.toAnswer, week: snapshot.week
    )
    let data = try projection.encodeForWidget()
    try data.write(to: directory.appendingPathComponent(widgetFile), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  private static func cleanupPending(_ local: URL) -> Bool {
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: local.path) else { return true }
    return names.contains(cleanupFile)
  }

  private static func oweCleanup(_ local: URL?) -> Bool {
    guard let local = local else { return false }
    let file = local.appendingPathComponent(cleanupFile)
    do {
      // This marker carries no event data. It can fence a generation even after the device locks.
      try Data([1]).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      return read(file, limit: 1) == Data([1])
    } catch { return false }
  }

  static func finishCleanup() -> Bool {
    lock.lock(); defer { lock.unlock() }
    return erase(privateRecords()) { $0 == cleanupFile }
  }

  static func revoke() -> Bool {
    lock.lock(); defer { lock.unlock() }
    let local = privateRecords()
    let owed = oweCleanup(local)
    let publicRevoked = mark(shared(), revoked, shared: true)
    let privateRevoked = mark(local, revoked)
    let widgetRevoked = clearWidgetProjection()
    return owed && publicRevoked && privateRevoked && widgetRevoked
  }

  /// Both marker reads must agree before a snapshot may be used.
  static func readLive() -> Active? {
    lock.lock(); defer { lock.unlock() }
    guard let local = privateRecords(), !cleanupPending(local), let group = shared(), let before = marker(local) else { return nil }
    let parts = before.components(separatedBy: "\n")
    guard parts.count == 2, isInstance(parts[0]), let id = generationID(parts[1]), marker(group) == id,
          let data = read(recordURL(local, parts[0]), limit: CalendarRecord.most),
          let snapshot = CalendarRecord.read(data), !snapshot.hasTitles, marker(local) == before, marker(group) == id, !cleanupPending(local) else { return nil }
    return Active(generation: Generation(pairing: parts[0], id: id), snapshot: snapshot)
  }

  private static func recordURL(_ root: URL, _ pairing: String) -> URL {
    root.appendingPathComponent(pairing, isDirectory: true).appendingPathComponent(CalendarRecord.fileName)
  }

  static func recordPath(_ pairing: String) -> String {
    guard isInstance(pairing), let root = privateRecords() else { return "" }
    return recordURL(root, pairing).path
  }

  static func publish(_ pairing: String, _ snapshot: CalSnapshot) -> Active? {
    lock.lock(); defer { lock.unlock() }
    guard !snapshot.hasTitles, isInstance(pairing), let local = privateRecords(), !cleanupPending(local), let group = shared(),
          marker(local) == revoked, marker(group) == revoked, let data = CalendarRecord.write(snapshot) else { return nil }
    let id = UUID().uuidString.lowercased()
    let path = recordURL(local, pairing)
    do {
      try FileManager.default.createDirectory(at: path.deletingLastPathComponent(), withIntermediateDirectories: true)
      try data.write(to: path, options: [.atomic, .completeFileProtection])
      let showWidget = !WidgetAccounts.appLockEnabled()
      if showWidget { try writeWidgetData(snapshot, pairing: pairing, in: group) }
      guard mark(local, "\(pairing)\n\(id)"), mark(group, id, shared: true), markWidget(group, showWidget ? id : revoked), let current = readLive(),
            current.snapshot == snapshot, current.generation.id == id else {
        _ = revoke()
        return nil
      }
      return current
    } catch { return nil }
  }

  /// A directory that cannot be listed is an unresolved wipe.
  private static func erase(_ root: URL?, where remove: (String) -> Bool) -> Bool {
    guard let root = root else { return false }
    let fm = FileManager.default
    do {
      let names = try fm.contentsOfDirectory(atPath: root.path)
      for name in names where remove(name) { try fm.removeItem(at: root.appendingPathComponent(name)) }
      return try fm.contentsOfDirectory(atPath: root.path).allSatisfy { !remove($0) }
    } catch { return false }
  }

  static func eraseRecords() -> Bool {
    lock.lock(); defer { lock.unlock() }
    let local = erase(privateRecords()) { $0 != generationFile && $0 != cleanupFile }
    let legacy = erase(shared()) { $0 != generationFile }
    return local && legacy
  }

  static func eraseInactive(_ pairing: String) -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard isInstance(pairing) else { return false }
    let local = erase(privateRecords()) { $0 == pairing }
    let legacy = erase(shared()) { $0 == pairing || $0 == liveName }
    return local && legacy
  }

  static func widgetOccurrence(_ snapshot: CalSnapshot) -> CalEvent? {
    snapshot.days.flatMap { $0.events }.filter { $0.label.word != "busy" && $0.startMs >= snapshot.writtenAt }
      .min { $0.startMs < $1.startMs }
  }
}
