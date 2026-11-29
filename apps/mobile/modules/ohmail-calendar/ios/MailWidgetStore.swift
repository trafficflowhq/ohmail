import CoreFoundation
import CryptoKit
import Foundation

func isWidgetRouteID(_ id: String) -> Bool {
  id.range(of: #"\A[A-Za-z0-9._:-]{1,128}\z"#, options: .regularExpression) != nil
}

func widgetAccountTag(_ pairing: String) -> String {
  SHA256.hash(data: Data(pairing.utf8)).map { String(format: "%02x", $0) }.joined()
}

struct MailWidgetData: Codable {
  let accountTag: String
  struct Details: Codable {
    let sender: String
    let subject: String
  }
  struct Freshness: Codable {
    let checkedAt: Int64
    let offline: Bool
  }
  struct Foot: Codable {
    let news: Int
    let receipts: Int
  }
  struct Row: Codable {
    let id: String?
    let at: Int64
    let squares: String
    let details: Details?
  }
  let unread: Int
  let waiting: Int
  let later: Int
  let rows: [Row]
  let answers: [Row]
  let foot: Foot?
  let freshness: Freshness?

  func withoutDetails() -> Self {
    let strip: (Row) -> Row = { Row(id: $0.id, at: $0.at, squares: $0.squares, details: nil) }
    return Self(accountTag: accountTag, unread: unread, waiting: waiting, later: later,
                rows: rows.map(strip), answers: answers.map(strip), foot: foot, freshness: freshness)
  }
}

enum MailWidgetStore {
  private struct PublicCopy: Codable {
    let generation: UUID
    let data: MailWidgetData
  }

  private struct PrivateCopy: Codable {
    let pairing: String
    let generation: UUID
    let rows: [String]
    let answers: [String]
  }

  private static func url(shared: Bool) -> URL? {
    let fm = FileManager.default
    let root: URL?
    if shared {
      guard let group = Bundle.main.object(forInfoDictionaryKey: "OhcalGroup") as? String else { return nil }
      root = fm.containerURL(forSecurityApplicationGroupIdentifier: group)
    } else {
      root = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
    }
    guard var directory = root?.appendingPathComponent("mail-widget", isDirectory: true) else { return nil }
    do {
      try fm.createDirectory(at: directory, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try directory.setResourceValues(values)
      return directory.appendingPathComponent("snapshot")
    } catch { return nil }
  }

  private static func read<T: Decodable>(_ type: T.Type, at snapshot: URL?) -> T? {
    guard let path = snapshot,
          let size = try? path.resourceValues(forKeys: [.fileSizeKey]).fileSize, size < 12288,
          let bytes = try? Data(contentsOf: path) else { return nil }
    return try? JSONDecoder().decode(type, from: bytes)
  }

  private static func publishedGeneration(_ shared: URL?) -> UUID? {
    guard let marker = shared?.deletingLastPathComponent().appendingPathComponent("generation"),
          let text = try? String(contentsOf: marker, encoding: .ascii) else { return nil }
    return UUID(uuidString: text)
  }

  private static func mark(_ id: UUID?, at shared: URL?) -> Bool {
    guard let marker = shared?.deletingLastPathComponent().appendingPathComponent("generation") else { return false }
    do {
      try Data((id?.uuidString ?? "revoked").utf8).write(
        to: marker, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
      )
      return true
    } catch {
      if id == nil {
        try? FileManager.default.removeItem(at: marker)
        return publishedGeneration(shared) == nil
      }
      return false
    }
  }

  private static func previewAllowed(at shared: URL?) -> Bool {
    let file = shared?.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent(WidgetAccounts.appLockFile)
    return !WidgetAccounts.appLockEnabled(at: file)
  }

  static func presentation(shared: URL? = url(shared: true), allowDetails: Bool = false, accountTag: String? = nil)
    -> (id: UUID, data: MailWidgetData)? {
    guard previewAllowed(at: shared), let generation = publishedGeneration(shared), let copy = read(PublicCopy.self, at: shared),
          copy.generation == generation, publishedGeneration(shared) == generation,
          accountTag == nil || accountTag == copy.data.accountTag,
          previewAllowed(at: shared) else { return nil }
    return (copy.generation, allowDetails ? copy.data : copy.data.withoutDetails())
  }

  static func clear() -> Bool {
    clear(shared: url(shared: true), local: url(shared: false), removeItem: FileManager.default.removeItem(at:))
  }

  static func clear(shared: URL?, local: URL?, removeItem: (URL) throws -> Void) -> Bool {
    var cleared = mark(nil, at: shared)
    for snapshot in [shared, local] {
      guard let path = snapshot else { cleared = false; continue }
      do { try removeItem(path) }
      catch { if (error as NSError).code != NSFileNoSuchFileError { cleared = false } }
    }
    return cleared
  }

  static func clearIfForeign(_ pairing: String) -> Bool {
    if read(PrivateCopy.self, at: url(shared: false))?.pairing == pairing { return true }
    return clear()
  }

  static func clearIfOwner(_ pairing: String) -> Bool {
    if let held = read(PrivateCopy.self, at: url(shared: false)), held.pairing != pairing { return true }
    return clear()
  }

  static func keep(_ pairing: String, _ raw: String?, allowDetails: Bool = false) -> Bool {
    guard let raw = raw else { return clear() }
    guard let local = url(shared: false), let group = url(shared: true) else { return false }
    return write(pairing, raw, shared: group, local: local, allowDetails: allowDetails)
  }

  static func write(_ pairing: String, _ raw: String, shared: URL, local: URL, allowDetails: Bool = false) -> Bool {
    guard let bytes = raw.data(using: .utf8), bytes.count < 12288,
          let record = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any],
          Set(record.keys).subtracting(["foot", "freshness"]) == ["unread", "waiting", "later", "rows", "answers"],
          let unread = integer(record["unread"], max: 9999), let waiting = integer(record["waiting"], max: 9999),
          let later = integer(record["later"], max: 9999),
          let rows = readRows(record["rows"], maximum: unread), let answers = readRows(record["answers"], maximum: later) else { return false }
    var foot: MailWidgetData.Foot? = nil
    if let rawFoot = record["foot"] {
      guard let counts = rawFoot as? [String: Any], Set(counts.keys) == ["news", "receipts"],
            let news = integer(counts["news"], max: 9999), let receipts = integer(counts["receipts"], max: 9999) else { return false }
      foot = .init(news: Int(news), receipts: Int(receipts))
    }
    var freshness: MailWidgetData.Freshness? = nil
    if let rawFreshness = record["freshness"] {
      guard let state = rawFreshness as? [String: Any], Set(state.keys) == ["checkedAt", "offline"],
            let checkedAt = integer(state["checkedAt"], max: 8_640_000_000_000_000),
            let offline = state["offline"] as? NSNumber, CFGetTypeID(offline) == CFBooleanGetTypeID() else { return false }
      freshness = .init(checkedAt: checkedAt, offline: offline.boolValue)
    }
    let id = UUID()
    let data = MailWidgetData(accountTag: widgetAccountTag(pairing), unread: Int(unread), waiting: Int(waiting), later: Int(later),
                              rows: rows.map { $0.1 }, answers: answers.map { $0.1 }, foot: foot, freshness: freshness)
    let publicCopy = PublicCopy(generation: id, data: allowDetails ? data : data.withoutDetails())
    let privateCopy = PrivateCopy(pairing: pairing, generation: id, rows: rows.map { $0.0 }, answers: answers.map { $0.0 })
    do {
      let encoder = JSONEncoder()
      try encoder.encode(privateCopy).write(to: local, options: [.atomic, .completeFileProtection])
      try encoder.encode(publicCopy).write(to: shared, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      if mark(id, at: shared) { return true }
    } catch {}
    _ = clear(shared: shared, local: local, removeItem: FileManager.default.removeItem(at:))
    return false
  }

  static func target(_ pairing: String, _ id: String, _ action: String,
                     shared: URL? = url(shared: true), local: URL? = url(shared: false)) -> String? {
    guard previewAllowed(at: shared), let copy = read(PrivateCopy.self, at: local),
          copy.pairing == pairing, let published = publishedGeneration(shared), previewAllowed(at: shared) else { return nil }
    let place = ["ohbox", "screener", "later", "reads", "receipts"].contains(action)
    if id == widgetAccountTag(pairing) {
      if place { return action }
      guard action.hasPrefix("r:") || action.hasPrefix("a:") else { return nil }
      let letter = String(action.dropFirst(2))
      return isWidgetRouteID(letter) ? letter : nil
    }
    // A previously rendered legacy link can still use the current published slot.
    guard UUID(uuidString: id) == published, published == copy.generation else { return nil }
    if place { return action }
    guard action.count == 2, let type = action.first, let index = action.last?.wholeNumberValue,
          ["a", "r"].contains(type) else { return nil }
    let letters = type == "a" ? copy.answers : copy.rows
    return letters.indices.contains(index) ? letters[index] : nil
  }

  private static func integer(_ raw: Any?, max: Int64) -> Int64? {
    guard let n = raw as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
          n.doubleValue == Double(n.int64Value), (0...max).contains(n.int64Value) else { return nil }
    return n.int64Value
  }

  private static func readRows(_ raw: Any?, maximum: Int64) -> [(String, MailWidgetData.Row)]? {
    guard let rows = raw as? [[String: Any]], rows.count <= min(5, Int(maximum)) else { return nil }
    var result: [(String, MailWidgetData.Row)] = []
    for row in rows {
      guard Set(row.keys).subtracting(["details"]) == ["id", "at", "squares"],
            let id = row["id"] as? String, isWidgetRouteID(id),
            let at = integer(row["at"], max: 8_640_000_000_000_000),
            let squares = row["squares"] as? String, squares.range(of: #"\A[urs]{1,7}\z"#, options: .regularExpression) != nil else { return nil }
      var details: MailWidgetData.Details? = nil
      if let rawDetails = row["details"] {
        guard let fields = rawDetails as? [String: String], Set(fields.keys) == ["sender", "subject"],
              let sender = fields["sender"], let subject = fields["subject"],
              CalendarRecord.widgetText(sender) == sender, CalendarRecord.widgetText(subject) == subject else { return nil }
        details = .init(sender: sender, subject: subject)
      }
      result.append((id, .init(id: id, at: at, squares: squares, details: details)))
    }
    return result
  }
}
