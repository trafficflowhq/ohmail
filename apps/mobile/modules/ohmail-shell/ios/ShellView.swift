import ExpoModulesCore
import UIKit
import WebKit

/**
 * THE PHONE'S SHELL (iOS): one WKWebView showing the shared views from the bundle, under the
 * shell's own scheme, sealed as Android's `ShellView.kt` is: a compiled content rule list blocks
 * every load except shell resources and local blobs (no view is made if it does not compile); only the
 * main frame of the shell's origin may post, answered as data through the reply handler; the main
 * frame stays on the start page and a pressed link is held under a token while the page asks; the
 * keeper's kinds are answered here. Each web view instance has an epoch. A view shows one scope's
 * page, or, asked to be the door's and given no scope, the second start page (`door.html`); asked to
 * be the door's and handed a scope, it shows neither and says so. Cookies are inert: the page reads and writes
 * none, and the store's jar is emptied (and from iOS 17 shut) before a view loads anything (`sealJar`). The system's
 * text size scales the page (`pageZoom`).
 */
final class ShellView: ExpoView, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
  let onMessage = EventDispatcher()
  let onEpoch = EventDispatcher()
  let onLinkAsk = EventDispatcher()
  let onMailto = EventDispatcher()
  let onRefused = EventDispatcher()

  private let door = SchemeDoor()
  private var web: WKWebView?
  private var epoch = ""
  private var scope: String?
  private var doorPage = false
  /** The start page the web view was made at: the one place its main frame may stand. */
  private var startPage = shellStart
  private var keyboardBottom: NSLayoutConstraint?
  private var held: (token: String, epoch: String, url: URL, at: Date)?
  private var ends: [Date] = []
  private var pieces: [Int: Gathering] = [:]

  /** One message gathering: its text so far, that text's UTF-8 size and how many pieces it took. */
  private struct Gathering {
    var text = ""
    var bytes = 0
    var count = 0
  }

  /* The joiners' bounds, the values and the counting of `framing.ts`: UTF-8 bytes and pieces, never characters. */
  /** Where the page cuts a message, in UTF-16 code units. */
  private static let pieceCut = 256 * 1024
  /** The largest message joined back, in UTF-8 bytes. */
  private static let joinedMax = 96 * 1024 * 1024
  /** The largest piece, in UTF-8 bytes: a cut of `pieceCut` code units encodes to at most three bytes each. */
  private static let pieceMaxBytes = 3 * pieceCut
  /** The most pieces one message is cut into: one more than `joinedMax` over `pieceCut`, as a cut never halves a pair. */
  private static let piecesMax = joinedMax / pieceCut + 1
  private static let gatheringMax = 8
  private static let gatheredTotalMax = 128 * 1024 * 1024

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    ShellRuntime.attach(self)
    NotificationCenter.default.addObserver(
      self, selector: #selector(textSizeChanged), name: UIContentSizeCategory.didChangeNotification, object: nil)
  }

  func setScope(_ next: String?) {
    guard next != scope else { return }
    scope = next
    asked()
  }

  /** Whether this view is the door's. A change is a new page. */
  func setDoor(_ next: Bool) {
    guard next != doorPage else { return }
    doorPage = next
    asked()
  }

  /**
   * The page this view shows, by what it was asked to be: the door's page with no scope, one scope's page with a
   * scope of the keeper's shape, and none otherwise. The door's with a scope is none: a page with no scope must
   * never stand over a live one's keeper.
   */
  private var page: URL? {
    if doorPage { return scope == nil ? shellDoor : nil }
    if let s = scope, Keeper.isScope(s) { return shellStart }
    return nil
  }

  private func asked() {
    destroyWeb()
    if doorPage, scope != nil { onRefused(["why": "door"]); return }
    if page != nil { build() }
  }

  /** A new web view at the start page, a new epoch: the page starts over from its keeper. */
  func rebuild() {
    destroyWeb()
    if page != nil { build() }
  }

  private func build() {
    guard let at = page else { return }
    // A build whose page carries no door has none to show.
    guard door.csp != nil, door.lists(String(at.path.dropFirst())) else { onRefused(["why": "noShell"]); return }
    let live = scope
    // WebKit reads picked files and encoded images through local blob URLs.
    let rules = """
    [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
     {"trigger":{"url-filter":"^blob:"},"action":{"type":"ignore-previous-rules"}},
     {"trigger":{"url-filter":"^\(shellScheme)://\(shellHost)/"},"action":{"type":"ignore-previous-rules"}}]
    """
    WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "shell-seal", encodedContentRuleList: rules) { [weak self] list, error in
      DispatchQueue.main.async {
        guard let self = self else { return }
        guard let list = list, error == nil else { self.onRefused(["why": "rules"]); return }
        // A scope or a page that changed while the rules compiled builds its own.
        guard self.scope == live, self.page == at, self.web == nil else { return }
        ShellView.sealJar { [weak self] in
          // Likewise while the jar was sealed.
          guard let self = self, self.scope == live, self.page == at, self.web == nil else { return }
          self.make(list, at)
        }
      }
    }
  }

  /**
   * THE COOKIE JAR, EMPTIED AND SHUT BEFORE THE FIRST LOAD; `done` runs on the main queue once it is. The view keeps
   * the default, persistent store on purpose: the page's mail store lives in its IndexedDB and localStorage and must
   * survive a relaunch, and `.nonPersistent()` would lose them with the cookies. So the jar is sealed instead: from
   * iOS 17 it refuses every cookie (`.disallow`), and on every version it is emptied, the load waiting for both. The
   * trade-off below iOS 17 (the deployment target is 15.1): a cookie could be stored while a view lives, though
   * nothing offers one (the scheme door sets none, every other load is blocked, `document.cookie` is inert), and it
   * would not outlive the next view's sealing. The sign-in browser has its own non-persistent store, untouched here.
   */
  private static func sealJar(_ done: @escaping () -> Void) {
    let store = WKWebsiteDataStore.default()
    let sealed = DispatchGroup()
    if #available(iOS 17.0, *) {
      sealed.enter()
      store.httpCookieStore.setCookiePolicy(.disallow) { sealed.leave() }
    }
    sealed.enter()
    store.removeData(ofTypes: [WKWebsiteDataTypeCookies], modifiedSince: .distantPast) { sealed.leave() }
    sealed.notify(queue: .main, execute: done)
  }

  private func make(_ rules: WKContentRuleList, _ at: URL) {
    let config = WKWebViewConfiguration()
    config.setURLSchemeHandler(door, forURLScheme: shellScheme)
    config.userContentController.add(rules)
    // Before any script of the page's: no peer connection, which no rule list governs (a frame the page makes is not reached).
    config.userContentController.addUserScript(WKUserScript(
      source: "(function(){for(var n of ['RTCPeerConnection','webkitRTCPeerConnection']){"
        + "try{Object.defineProperty(window,n,{value:undefined,writable:false,configurable:false})}catch(e){}}})();",
      injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page))
    // No cookie in any frame: the page names no host and keeps no session, so `document.cookie` holds nothing.
    config.userContentController.addUserScript(WKUserScript(
      source: "(function(){try{Object.defineProperty(Document.prototype,'cookie',{get:function(){return ''},set:function(){},configurable:false})}catch(e){}})();",
      injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page))
    config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "ohmailShell")
    // The default, persistent store, its cookie jar sealed before this view was made (`sealJar`).
    config.websiteDataStore = .default()
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    config.dataDetectorTypes = []
    config.allowsInlineMediaPlayback = false
    config.mediaTypesRequiringUserActionForPlayback = .all
    let w = WKWebView(frame: bounds, configuration: config)
    ShellView.fitText(w)
    w.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    w.allowsLinkPreview = false
    w.navigationDelegate = self
    w.uiDelegate = self
    if #available(iOS 16.4, *) { w.isInspectable = ShellView.debuggable }
    epoch = ShellView.mint()
    pieces = [:]
    addSubview(w)
    if !doorPage { fitAboveKeyboard(w) }
    web = w
    startPage = at
    onEpoch(["epoch": epoch])
    var parts = URLComponents(url: at, resolvingAgainstBaseURL: false)!
    parts.queryItems = [URLQueryItem(name: "epoch", value: epoch)]
    w.load(URLRequest(url: parts.url!))
  }

  private func fitAboveKeyboard(_ w: WKWebView) {
    let guide = keyboardLayoutGuide
    guide.followsUndockedKeyboard = true
    let limit = w.bottomAnchor.constraint(lessThanOrEqualTo: guide.topAnchor)
    if #available(iOS 17.0, *) {
      guide.usesBottomSafeArea = false
    } else {
      limit.constant = safeAreaInsets.bottom
    }
    keyboardBottom = limit

    w.translatesAutoresizingMaskIntoConstraints = false
    let fullHeight = w.bottomAnchor.constraint(equalTo: bottomAnchor)
    fullHeight.priority = .defaultHigh
    NSLayoutConstraint.activate([
      w.leadingAnchor.constraint(equalTo: leadingAnchor),
      w.trailingAnchor.constraint(equalTo: trailingAnchor),
      w.topAnchor.constraint(equalTo: topAnchor),
      fullHeight,
    ])
    // The hardware keyboard's shortcut bar can cover the dock without changing the visual viewport.
    guide.setConstraints([limit], activeWhenNearEdge: .bottom)
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    if #unavailable(iOS 17.0) {
      keyboardBottom?.constant = safeAreaInsets.bottom
    }
  }

  /** The system's text size as a zoom of the whole page, so its layout reflows around larger words. */
  private static func textScale() -> CGFloat {
    let scaled = UIFontMetrics(forTextStyle: .body).scaledValue(for: 17) / 17
    return min(max(scaled, 0.85), 2.0)
  }

  private static func fitText(_ page: WKWebView) {
    page.pageZoom = textScale()
    ShellRuntime.drawn(at: Double(page.pageZoom))
  }

  @objc private func textSizeChanged() {
    if let web = web { ShellView.fitText(web) }
  }

  func destroyWeb() {
    held = nil
    pieces = [:]
    epoch = ""
    if keyboardBottom != nil {
      keyboardLayoutGuide.removeAllTrackedConstraints()
      keyboardBottom = nil
    }
    web?.configuration.userContentController.removeAllScriptMessageHandlers()
    web?.removeFromSuperview()
    web = nil
  }

  // ── the bridge ──────────────────────────────────────────────────────────────────────────────────

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                             replyHandler: @escaping (Any?, String?) -> Void) {
    let origin = message.frameInfo.securityOrigin
    guard message.frameInfo.isMainFrame, origin.protocol == shellScheme, origin.host == shellHost,
          let text = message.body as? String, let data = text.data(using: .utf8),
          let head = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          head["epoch"] as? String == epoch, !epoch.isEmpty else {
      ShellRuntime.count("bridgeDropped")
      replyHandler(nil, nil)
      return
    }
    replyHandler(nil, nil)
    route(text, head)
  }

  private func route(_ text: String, _ head: [String: Any]) {
    let id = head["id"] as? Int ?? -1
    switch head["kind"] as? String {
    case "piece":
      // Bounded as `framing.ts`'s joiner is, in UTF-8 bytes and in pieces: one piece, one message's bytes and pieces,
      // the messages open, and all of them together. A message past any of them, or out of order, is dropped and forgotten.
      let chunk = head["chunk"] as? String ?? ""
      let open = pieces[id]
      if open == nil && pieces.count >= ShellView.gatheringMax { ShellRuntime.count("bridgeDropped"); return }
      let next = open?.count ?? 0
      let bytes = chunk.utf8.count
      let gathered = pieces.values.reduce(0) { $0 + $1.bytes }
      if head["seq"] as? Int != next || bytes > ShellView.pieceMaxBytes || next >= ShellView.piecesMax
        || (open?.bytes ?? 0) + bytes > ShellView.joinedMax || gathered + bytes > ShellView.gatheredTotalMax {
        pieces[id] = nil
        ShellRuntime.count("bridgeDropped")
        return
      }
      var g = pieces.removeValue(forKey: id) ?? Gathering()
      g.text.append(chunk)
      g.bytes += bytes
      g.count += 1
      pieces[id] = g
    case "joined":
      guard let g = pieces.removeValue(forKey: id), head["count"] as? Int == g.count, let d = g.text.data(using: .utf8),
            let inner = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
            inner["id"] as? Int == id, inner["epoch"] as? String == epoch else { ShellRuntime.count("bridgeDropped"); return }
      route(g.text, inner)
    case "keep", "kept", "keepRows", "keptRows":
      keep(head, epoch)
    default:
      onMessage(["epoch": epoch, "origin": "\(shellScheme)://\(shellHost)", "mainFrame": true, "data": text])
    }
  }

  /** Data to the page of `at`, as an argument, never as source text. */
  func post(_ at: String, _ json: String) {
    DispatchQueue.main.async {
      guard !at.isEmpty, at == self.epoch, let w = self.web else { ShellRuntime.count("postDropped"); return }
      w.callAsyncJavaScript("window.__ohmailShell && window.__ohmailShell(m)", arguments: ["m": json], in: nil, in: .page, completionHandler: nil)
    }
  }

  private func answer(_ at: String, _ id: Int, _ body: [String: Any]) {
    var b = body
    b["id"] = id
    b["epoch"] = at
    if let d = try? JSONSerialization.data(withJSONObject: b), let s = String(data: d, encoding: .utf8) { post(at, s) }
  }

  private func keep(_ m: [String: Any], _ at: String) {
    let id = m["id"] as? Int ?? -1
    let kind = m["kind"] as? String
    let nested = kind == "keepRows" && doorPage && scope == nil ? m["ask"] as? [String: Any] : nil
    let ask = nested ?? m
    let legacy = kind == "keepRows" && ask["legacy"] as? Bool == true
    guard let live = (legacy && nested != nil) ? ask["scope"] as? String : scope else {
      return answer(at, id, ["ok": false, "refused": "notReady"])
    }
    let k = Keeper.shared
    switch kind {
    case "keep":
      guard !k.families.isEmpty else { return answer(at, id, ["ok": false, "refused": "notReady"]) }
      guard let key = m["key"] as? String else { return answer(at, id, ["ok": false, "refused": "malformed"]) }
      let value = m["value"] as? String
      k.run({ k.keep(live, key, value) }) { ok in
        if !ok { ShellRuntime.count("keeperRefused") }
        self.answer(at, id, ["ok": true, "kept": ok])
      }
    case "kept":
      // The live scope's words, and its refusals alone.
      k.run({ k.kept(live).map { ($0, k.refused(live)) } }) { reading in
        guard let r = reading else { return self.answer(at, id, ["ok": false, "refused": "notKept"]) }
        let refused: [[Any]] = r.1.map { (name: (String, String?)) -> [Any] in [name.0, (name.1 as Any?) ?? NSNull()] }
        self.answer(at, id, ["ok": true, "words": r.0.map { [$0.0, $0.1] }, "refused": refused])
      }
    case "keepRows":
      guard ask["scope"] as? String == live else { return answer(at, id, ["ok": false, "refused": "foreignScope"]) }
      let puts = (ask["puts"] as? [[String: Any]] ?? []).compactMap { r -> Keeper.Row? in
        guard let t = r["type"] as? String, let i = r["id"] as? String, let j = r["json"] as? String else { return nil }
        return Keeper.Row(type: t, id: i, json: j)
      }
      let deletes = (ask["deletes"] as? [[String]] ?? []).compactMap { p in p.count == 2 ? (p[0], p[1]) : nil }
      k.run({ k.keepRows(live, puts, deletes, legacy: legacy) }) { ok in
        let response: [String: Any] = nested == nil ? ["ok": true, "kept": ok] : ["ok": true, "answer": ["kept": ok]]
        self.answer(at, id, response)
      }
    case "keptRows":
      guard m["scope"] as? String == live else { return answer(at, id, ["ok": false, "refused": "foreignScope"]) }
      let after = (m["after"] as? [String]).flatMap { $0.count == 2 ? ($0[0], $0[1]) : nil }
      k.run({ k.keptRows(live, after: after) }) { portion in
        guard let p = portion else { return self.answer(at, id, ["ok": false, "refused": "notKept"]) }
        self.answer(at, id, ["ok": true, "rows": p.rows.map { ["type": $0.type, "id": $0.id, "json": $0.json] }, "more": p.more])
      }
    default: break
    }
  }

  // ── navigation ──────────────────────────────────────────────────────────────────────────────────

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url else { return decisionHandler(.cancel) }
    let mainFrame = action.targetFrame?.isMainFrame ?? true
    if mainFrame, url.scheme == shellScheme, url.host == shellHost, url.path == startPage.path, action.navigationType == .other {
      return decisionHandler(.allow)
    }
    if !mainFrame, url.absoluteString == "about:srcdoc" { return decisionHandler(.allow) }
    // A press is the person's own activation of a link: a frame the press did not name is not one.
    if action.navigationType == .linkActivated { pressed(url) } else { ShellRuntime.count("navigationCancelled") }
    decisionHandler(.cancel)
  }

  /** A link the person pressed: a letter to write goes to the page's composer; an address to leave for is held and asked. */
  private func pressed(_ url: URL) {
    let scheme = url.scheme?.lowercased() ?? ""
    if scheme == "mailto" {
      onMailto(["epoch": epoch, "url": url.absoluteString])
    } else if ["https", "http", "tel"].contains(scheme), url.host != shellHost {
      let token = ShellView.mint()
      held = (token, epoch, url, Date())
      onLinkAsk(["epoch": epoch, "token": token, "url": url.absoluteString])
    } else {
      ShellRuntime.count("navigationCancelled")
    }
  }

  func openHeld(_ token: String) -> Bool {
    guard let h = held else { return false }
    held = nil
    guard h.token == token, h.epoch == epoch, Date().timeIntervalSince(h.at) <= 60 else { return false }
    UIApplication.shared.open(h.url)
    return true
  }

  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
               for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    /* WebKit asks for a window a script opened only inside the person's press (scripts may not open windows by
       themselves here): the page's own way out (`openLink`), held and asked as a pressed link. No window is made. */
    if webView === web, let url = action.request.url { pressed(url) } else { ShellRuntime.count("windowRefused") }
    return nil
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    guard webView === web else { return }
    let ended = epoch
    destroyWeb()
    // Retire the dead page immediately, even if rebuilding stalls before the next view exists.
    onEpoch(["epoch": ""])
    ShellRuntime.count("rendererKilled")
    let now = Date()
    ends = ends.filter { now.timeIntervalSince($0) <= 60 } + [now]
    if ends.count > 3 { onRefused(["why": "ended", "epoch": ended]); return }
    if page != nil { build() }
  }

  private static var debuggable: Bool {
    #if DEBUG
    return true
    #else
    return false
    #endif
  }

  private static func mint() -> String {
    var b = [UInt8](repeating: 0, count: 16)
    _ = SecRandomCopyBytes(kSecRandomDefault, b.count, &b)
    return b.map { String(format: "%02x", $0) }.joined()
  }
}
