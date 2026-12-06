import AppIntents
import SwiftUI
import WidgetKit

enum WidgetWords {
  static let locale = Locale.current
  static let german = locale.language.languageCode?.identifier == "de"

  static func text(_ english: String, _ german: String) -> String {
    Self.german ? german : english
  }

  static let onHot = Color(red: 0.071, green: 0.063, blue: 0.055)

  static func sheet(_ scheme: ColorScheme) -> Color {
    scheme == .dark ? Color(red: 0.118, green: 0.106, blue: 0.094) : .white
  }

  static func calendarHot(_ scheme: ColorScheme) -> Color {
    scheme == .dark ? Color(red: 0.50, green: 0.63, blue: 1) : Color(red: 0.12, green: 0.29, blue: 1)
  }

  static func mailHot(_ scheme: ColorScheme) -> Color {
    scheme == .dark ? Color(red: 1, green: 0.42, blue: 0.24) : Color(red: 0.97, green: 0.26, blue: 0.10)
  }
}

enum WidgetType {
  static func regular(_ size: CGFloat = 13) -> Font { .custom("HankenGrotesk-Regular", size: size, relativeTo: .caption) }
  static func semibold(_ size: CGFloat = 13) -> Font { .custom("HankenGrotesk-SemiBold", size: size, relativeTo: .caption) }
  static func bold(_ size: CGFloat = 13) -> Font { .custom("HankenGrotesk-Bold", size: size, relativeTo: .caption) }
}

struct WidgetPaper<Content: View>: View {
  let scheme: ColorScheme
  @ViewBuilder let content: () -> Content

  private var sheet: Color { WidgetWords.sheet(scheme) }

  var body: some View {
    if #available(iOS 17.0, *) {
      content().frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .containerBackground(sheet, for: .widget)
    } else {
      content().frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(12).background(sheet)
    }
  }
}

#if OHMAIL_WIDGETS
private enum MailFace: String {
  case ohbox = "ohmail.ohbox"
  case doorbell = "ohmail.doorbell"
  case later = "ohmail.later"
  case unread = "ohmail.unread"

  var title: String {
    switch self {
    case .ohbox: return "Ohbox"
    case .doorbell: return WidgetWords.text("Doorbell", "Screener")
    case .later: return WidgetWords.text("Answer Later", "Später antworten")
    case .unread: return WidgetWords.text("Unread", "Ungelesen")
    }
  }

  var families: [WidgetFamily] {
    switch self {
    case .ohbox: return [.systemSmall, .systemMedium, .systemLarge]
    case .doorbell: return [.systemSmall]
    case .later: return [.systemSmall, .systemMedium]
    case .unread: return [.accessoryCircular, .accessoryInline, .accessoryRectangular]
    }
  }

  var action: String {
    self == .doorbell ? "screener" : self == .later ? "later" : "ohbox"
  }
}

private struct MailEntry: TimelineEntry {
  let date: Date
  let accountTag: String?
  let showDetails: Bool

  func presentation() -> (id: UUID, data: MailWidgetData)? {
    accountTag.flatMap { MailWidgetStore.presentation(allowDetails: showDetails, accountTag: $0) }
  }
}

@available(iOS 17.0, *)
private struct AccountMailTimeline: AppIntentTimelineProvider {
  let face: MailFace

  func placeholder(in context: Context) -> MailEntry { MailEntry(date: Date(), accountTag: nil, showDetails: false) }

  func snapshot(for configuration: MailWidgetConfiguration, in context: Context) async -> MailEntry {
    let open = (face == .ohbox || face == .later) && configuration.showDetails &&
      [.systemSmall, .systemMedium, .systemLarge].contains(context.family)
    return MailEntry(date: Date(), accountTag: context.isPreview ? nil : configuration.account?.id, showDetails: open)
  }

  func timeline(for configuration: MailWidgetConfiguration, in context: Context) async -> Timeline<MailEntry> {
    let entry = await snapshot(for: configuration, in: context)
    return Timeline(entries: [entry], policy: .after(entry.date.addingTimeInterval(1800)))
  }
}

private struct MailTile: View {
  @Environment(\.redactionReasons) private var redaction
  @Environment(\.colorScheme) private var scheme
  @Environment(\.widgetFamily) private var family
  let face: MailFace
  let copy: (id: UUID, data: MailWidgetData)?

  private var data: MailWidgetData? { redaction.isEmpty ? copy?.data : nil }
  private var freshnessWords: String? {
    guard let freshness = data?.freshness else { return nil }
    if freshness.offline { return "Offline" }
    let checked = Date(timeIntervalSince1970: Double(freshness.checkedAt) / 1000)
    guard Date().timeIntervalSince(checked) >= 3600 else { return nil }
    let time = checked.formatted(date: .omitted, time: .shortened)
    return WidgetWords.text("Checked \(time)", "Geprüft \(time)")
  }
  private var hot: Color { freshnessWords == nil ? WidgetWords.mailHot(scheme) : .secondary }
  private var amount: Int? { face == .later ? data?.later : data?.unread }
  private var letters: [MailWidgetData.Row] { (face == .later ? data?.answers : data?.rows) ?? [] }
  private var isOpen: Bool { letters.first?.details != nil }
  private var pill: Color {
    scheme == .dark ? Color(red: 0.204, green: 0.188, blue: 0.169) : Color(red: 0.941, green: 0.922, blue: 0.890)
  }

  var body: some View {
    WidgetPaper(scheme: scheme) {
      switch face {
      case .unread: accessory
      case .doorbell: doorbell
      default:
        if family == .systemMedium {
          HStack(alignment: .top, spacing: 16) {
            heading
            Spacer(minLength: 0)
            VStack(alignment: .leading, spacing: 6) { rows }
          }
        } else {
          VStack(alignment: .leading, spacing: 5) {
            heading
            if family == .systemLarge {
              Spacer(minLength: 10)
              VStack(alignment: .leading, spacing: isOpen ? 10 : 8) { rows }
              footer
            } else if family == .systemSmall && !isOpen {
              Spacer(minLength: 0)
              quietStrip
            } else { rows }
          }
        }
      }
    }
    .privacySensitive()
    .widgetURL(link(face.action))
  }

  private var heading: some View {
    let title = amount == nil ? WidgetWords.text("No mailbox", "Kein Postfach") :
      amount == 0 ? (face == .later ? WidgetWords.text("All answered", "Alles beantwortet") : WidgetWords.text("All read", "Alles gelesen")) : face.title
    return VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 4) {
        Text(freshnessWords ?? title).font(WidgetType.bold()).foregroundStyle(.secondary).lineLimit(1)
        if face == .ohbox, family != .systemSmall, let count = data?.waiting, count > 0, let door = link("screener") {
          Link(shown(count), destination: door)
            .font(WidgetType.bold()).padding(.horizontal, 7).padding(.vertical, 3)
            .foregroundStyle(WidgetWords.onHot).background(hot, in: Capsule())
        }
      }
      HStack(alignment: .bottom, spacing: 3) {
        if let count = amount, count > 0 {
          Text(shown(count)).font(.custom("BricolageGrotesque-ExtraBold", size: numeralSize, relativeTo: .title))
            .tracking(-2).minimumScaleFactor(0.65).lineLimit(1)
        }
        Circle().fill((amount ?? 0) > 0 ? hot : .primary)
          .frame(width: dotSize, height: dotSize)
          .padding(.bottom, (amount ?? 0) > 0 ? numeralSize * 0.12 : 0).accessibilityHidden(true)
      }
    }
  }

  private var numeralSize: CGFloat {
    if (amount ?? 0) > 99 { return 56 }
    if family == .systemSmall { return isOpen ? 56 : 72 }
    return family == .systemLarge && (amount ?? 0) < 100 ? 72 : 56
  }

  private var dotSize: CGFloat { numeralSize * ((amount ?? 0) > 0 ? 0.264 : 0.56) }

  @ViewBuilder private var quietStrip: some View {
    if !letters.isEmpty, let amount = amount {
      ViewThatFits(in: .horizontal) {
        ForEach((1...letters.count).reversed(), id: \.self) { count in
          HStack(spacing: face == .later ? 12 : 4) {
            ForEach(Array(letters.prefix(count).enumerated()), id: \.offset) { _, row in
              conversation(row.squares, limit: count > 1 ? 3 : 5)
            }
            if amount > count { Text("+\(amount - count)").font(WidgetType.regular()) }
          }.fixedSize(horizontal: true, vertical: false)
        }
        if let row = letters.first { conversation(row.squares, limit: 3) }
      }
    }
  }

  private var doorbell: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(freshnessWords ?? "Screener").font(WidgetType.bold()).foregroundStyle(.secondary)
      Spacer(minLength: 0)
      HStack {
        Spacer(minLength: 0)
        ZStack {
          let count = data?.waiting ?? 0
          Circle().fill(count > 0 && freshnessWords == nil ? hot : pill)
          if freshnessWords != nil { Circle().strokeBorder(.secondary, lineWidth: 2) }
          Text(count > 0 ? shown(count) : "•")
            .font(.custom("BricolageGrotesque-ExtraBold", size: count > 99 ? 32 : count > 9 ? 44 : 53, relativeTo: .title))
            .foregroundStyle(count > 0 && freshnessWords == nil ? WidgetWords.onHot : .primary)
        }.frame(width: 95, height: 95)
      }
    }
  }

  @ViewBuilder private var rows: some View {
    let limit = family == .systemLarge ? 4 : family == .systemMedium ? (isOpen ? 2 : 3) : 1
    ForEach(Array(letters.prefix(limit).enumerated()), id: \.offset) { index, row in
      let line = HStack(alignment: .top, spacing: 8) {
        if family == .systemLarge, let details = row.details {
          senderCircle(details.sender, unread: row.squares.contains("u"))
        }
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 6) {
            if let details = row.details {
              Text(details.sender).font(WidgetType.bold(family == .systemLarge ? 16 : 13)).lineLimit(1)
                .layoutPriority(1)
              if face == .later && family == .systemSmall { owedMark }
            }
            if row.details == nil || family != .systemSmall {
              let largeOpen = family == .systemLarge && row.details != nil
              conversation(row.squares, limit: face == .later ? 3 : row.details == nil || largeOpen ? 7 : 3,
                           step: largeOpen ? 8 : nil)
            }
            Spacer(minLength: 0)
            if family != .systemSmall {
              Text(Date(timeIntervalSince1970: Double(row.at) / 1000), style: .time)
                .font(WidgetType.regular()).monospacedDigit().foregroundStyle(.secondary).lineLimit(1)
            }
          }
          if let details = row.details {
            Text(details.subject).font(WidgetType.semibold()).lineLimit(1)
          }
        }
      }
      if family != .systemSmall, let url = link(row.id.map { (face == .later ? "a:" : "r:") + $0 } ?? (face == .later ? "a" : "r") + String(index)) {
        Link(destination: url) { line }
      } else { line }
    }
  }

  private func senderCircle(_ sender: String, unread: Bool) -> some View {
    ZStack(alignment: .topLeading) {
      Text(sender.prefix(1).uppercased())
        .font(.custom("BricolageGrotesque-ExtraBold", size: 13, relativeTo: .caption))
        .frame(width: 28, height: 28)
        .background(pill, in: Circle())
      if unread {
        Circle().fill(hot).frame(width: 10, height: 10)
          .overlay { Circle().strokeBorder(WidgetWords.sheet(scheme), lineWidth: 1) }
          .offset(x: -3, y: -3)
      }
    }.accessibilityHidden(true)
  }

  @ViewBuilder private var footer: some View {
    if face == .ohbox, let data = data, let foot = data.foot {
      HStack(spacing: 12) {
        footerItem("News", foot.news, "reads")
        footerItem(WidgetWords.text("Receipts", "Belege"), foot.receipts, "receipts")
        footerItem(WidgetWords.text("Later", "Später"), data.later, "later")
      }.lineLimit(1)
    }
  }

  @ViewBuilder private func footerItem(_ label: String, _ count: Int, _ action: String) -> some View {
    if count > 0, let url = link(action) {
      Link(destination: url) {
        HStack(spacing: 3) {
          Text(label).font(WidgetType.semibold()).foregroundStyle(.secondary)
          Text(count.formatted()).font(WidgetType.bold()).foregroundStyle(.primary)
        }.accessibilityElement(children: .combine)
      }
    }
  }

  @ViewBuilder private var accessory: some View {
    if family == .accessoryCircular {
      ZStack {
        AccessoryWidgetBackground()
        if let data = data, data.unread > 0 {
          Circle().fill(.primary)
          Text(shown(data.unread)).foregroundStyle(.background).font(.system(size: 21, weight: .black))
        } else { Circle().fill(.primary).frame(width: 8, height: 8) }
      }
    } else if let data = data {
      let words = WidgetWords.text("\(data.unread) unread · \(data.waiting) waiting", "\(data.unread) ungelesen · \(data.waiting) warten")
      if family == .accessoryInline { Text(words) }
      else {
        VStack(alignment: .leading, spacing: 4) {
          Text(words).lineLimit(1)
          if let row = data.rows.first { squares(row.squares, size: squareSize) }
        }
      }
    } else { Text("Ohbox") }
  }

  private var squareSize: CGFloat {
    if family == .systemLarge || (family == .systemMedium && face == .later) { return 16 }
    return family == .systemMedium || (face == .later && !isOpen) ? 12 : 8
  }

  private var owedMark: some View {
    RoundedRectangle(cornerRadius: squareSize == 16 ? 4 : 2)
      .strokeBorder(hot, lineWidth: squareSize == 16 ? 3.5 : squareSize == 12 ? 2.5 : 2)
      .frame(width: squareSize, height: squareSize)
      .accessibilityHidden(true)
  }

  private func conversation(_ value: String, limit: Int, step: CGFloat? = nil) -> some View {
    let size = step ?? squareSize
    return HStack(spacing: size == 16 ? 8 : 4) {
      squares(String(value.suffix(limit)), size: size)
        .padding(.horizontal, size == 8 ? 4 : 8)
        .frame(height: size == 16 ? 36 : size == 12 ? 30 : 22)
        .background(pill, in: Capsule())
      if face == .later { owedMark }
    }
  }

  private func squares(_ value: String, size: CGFloat) -> some View {
    let corner: CGFloat = size == 16 ? 4 : 2
    return HStack(spacing: size / 2) {
      ForEach(Array(value.enumerated()), id: \.offset) { _, state in
        RoundedRectangle(cornerRadius: corner)
          .fill(state == "u" ? hot : state == "r" ? Color.secondary.opacity(0.6) : Color.clear)
          .overlay { if state == "s" { RoundedRectangle(cornerRadius: corner).strokeBorder(.secondary, lineWidth: 1.5) } }
          .frame(width: size, height: size)
      }
    }.accessibilityHidden(true)
  }

  private func shown(_ count: Int) -> String { count > 99 ? "99+" : String(count) }

  private func link(_ action: String) -> URL? {
    guard redaction.isEmpty, let copy = copy,
          let scheme = Bundle.main.object(forInfoDictionaryKey: "OhcalWidgetScheme") as? String else { return nil }
    let selector = action.range(of: #"\A[ra][0-4]\z"#, options: .regularExpression) == nil
      ? copy.data.accountTag : copy.id.uuidString.lowercased()
    return URL(string: "\(scheme)://mail-widget/\(selector)/\(action)")
  }
}

private struct MailWidgetContent: View {
  let entry: MailEntry
  let face: MailFace

  var body: some View { MailTile(face: face, copy: entry.presentation()) }
}

private struct MailWidget: Widget {
  let face: MailFace

  init() { face = .ohbox }
  init(face: MailFace) { self.face = face }

  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: face.rawValue, intent: MailWidgetConfiguration.self,
                           provider: AccountMailTimeline(face: face)) { MailWidgetContent(entry: $0, face: face) }
      .configurationDisplayName(face.title).supportedFamilies(face.families)
  }
}

@main struct OhmailWidgets: WidgetBundle {
  var body: some Widget {
    MailWidget(face: .ohbox)
    MailWidget(face: .doorbell)
    MailWidget(face: .later)
    MailWidget(face: .unread)
  }
}
#if DEBUG
struct MailRowPreviews: PreviewProvider {
  static var previews: some View {
    let row = MailWidgetData.Row(id: "letter", at: 1_794_304_800_000, squares: "sru",
                                 details: .init(sender: "Mara König", subject: "Studio notes"))
    let record = MailWidgetData(accountTag: "preview", unread: 1, waiting: 0, later: 1,
                                rows: [row], answers: [row], foot: nil, freshness: nil)
    let copy = (id: UUID(), data: record)
    return Group {
      MailTile(face: .ohbox, copy: copy).previewContext(WidgetPreviewContext(family: .systemMedium))
      MailTile(face: .ohbox, copy: copy).previewContext(WidgetPreviewContext(family: .systemLarge))
      MailTile(face: .later, copy: copy).previewContext(WidgetPreviewContext(family: .systemSmall))
    }
  }
}
#endif
#endif
