import AppIntents
import Foundation

enum WidgetAccounts {
  private static func group() -> URL? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "OhcalGroup") as? String else { return nil }
    return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
  }

  private static func url() -> URL? { group()?.appendingPathComponent("widget-accounts") }

  static let appLockFile = "widget-settings/app-lock"

  static func appLockEnabled(at file: URL? = group()?.appendingPathComponent(appLockFile)) -> Bool {
    guard let file = file else { return true }
    do {
      let bytes = try Data(contentsOf: file)
      return bytes != Data([0])
    } catch let error as NSError {
      return error.domain != NSCocoaErrorDomain || error.code != NSFileReadNoSuchFileError
    }
  }

  static func setAppLock(_ enabled: Bool) -> Bool {
    guard let file = group()?.appendingPathComponent(appLockFile) else { return false }
    do {
      var folder = file.deletingLastPathComponent()
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      var backup = URLResourceValues()
      backup.isExcludedFromBackup = true
      try folder.setResourceValues(backup)
      try Data([enabled ? 1 : 0]).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      return appLockEnabled(at: file) == enabled
    } catch { return false }
  }

  static func publish(_ ids: [String]) -> Bool {
    guard var file = url() else { return false }
    var known = Set<String>()
    let tags = ids.filter { CalendarStore.isInstance($0) && known.insert($0).inserted }.prefix(32).map(widgetAccountTag)
    do {
      try JSONEncoder().encode(tags).write(to: file, options: [.atomic, .completeFileProtection])
      var settings = URLResourceValues()
      settings.isExcludedFromBackup = true
      try file.setResourceValues(settings)
      return true
    } catch { return false }
  }

  static func tags() -> [String] {
    guard let file = url(),
          let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 4096,
          let bytes = try? Data(contentsOf: file) else { return [] }
    return (try? JSONDecoder().decode([String].self, from: bytes)) ?? []
  }
}

@available(iOS 17.0, *)
struct PhoneWidgetAccount: AppEntity {
  let id: String
  let number: Int
  static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "Account")
  static let defaultQuery = PhoneWidgetAccountQuery()

  var displayRepresentation: DisplayRepresentation {
    let german = Locale.current.language.languageCode?.identifier == "de"
    let title = german ? "Konto \(number)" : "Account \(number)"
    return DisplayRepresentation(title: LocalizedStringResource(stringLiteral: title))
  }
}

@available(iOS 17.0, *)
struct PhoneWidgetAccountQuery: EntityQuery {
  private func accounts() -> [PhoneWidgetAccount] {
    WidgetAccounts.tags().enumerated().map { PhoneWidgetAccount(id: $0.element, number: $0.offset + 1) }
  }

  func entities(for identifiers: [String]) async throws -> [PhoneWidgetAccount] {
    accounts().filter { identifiers.contains($0.id) }
  }

  func suggestedEntities() async throws -> [PhoneWidgetAccount] { accounts() }

  func defaultResult() async -> PhoneWidgetAccount? {
    let profiles = accounts()
    return profiles.count == 1 ? profiles.first : nil
  }
}

@available(iOS 17.0, *)
struct PhoneWidgetConfiguration: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Account"
  @Parameter(title: "Account") var account: PhoneWidgetAccount?
}

@available(iOS 17.0, *)
struct MailWidgetConfiguration: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Mail widget"
  @Parameter(title: "Account") var account: PhoneWidgetAccount?
  @Parameter(title: "Show names and subjects", default: false) var showDetails: Bool
}
