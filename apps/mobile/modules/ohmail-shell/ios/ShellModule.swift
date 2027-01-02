import ExpoModulesCore
import QuickLook
import UIKit
import WebKit

/** The shell's counts: numbers by name, what the diagnostics may carry; and the views alive now. */
enum ShellRuntime {
  private static var counts: [String: Int] = [:]
  private static let lock = NSLock()
  private static let views = NSHashTable<ShellView>.weakObjects()
  static func count(_ name: String) { lock.lock(); counts[name, default: 0] += 1; lock.unlock() }
  static func snapshot() -> [String: Int] { lock.lock(); defer { lock.unlock() }; return counts }
  static func attach(_ view: ShellView) { lock.lock(); views.add(view); lock.unlock() }
  static func live() -> [ShellView] { lock.lock(); defer { lock.unlock() }; return views.allObjects }
  /** How much larger than the system's points the page is drawn: what a length is divided by on its way to the page. */
  private static var pageZoom = 1.0
  static func drawn(at zoom: Double) { lock.lock(); pageZoom = zoom; lock.unlock() }
  static func zoom() -> Double { lock.lock(); defer { lock.unlock() }; return pageZoom }
}

/** The one background task an upload holds. On the main queue only. */
final class FileWork {
  static let shared = FileWork()
  private var task = UIBackgroundTaskIdentifier.invalid

  func hold(_ on: Bool) {
    if !on { return end() }
    guard task == .invalid else { return }
    task = UIApplication.shared.beginBackgroundTask(withName: "ohmail.draft-files") { [weak self] in self?.end() }
  }

  private func end() {
    guard task != .invalid else { return }
    UIApplication.shared.endBackgroundTask(task)
    task = .invalid
  }
}

/** The shell's module (iOS). Written, not compiled here. */
public final class ShellModule: Module {
  private weak var approval: ApprovalBrowserController?
  /** The one export the picker is showing, held until it answers. */
  private var exporting: ExportAnswer?
  private var looking: LookAnswer?

  public func definition() -> ModuleDefinition {
    Name("OhmailShell")

    AsyncFunction("openSelfHostApproval") { (url: String, cookie: String, promise: Promise) in
      guard self.approval == nil, let top = self.appContext?.utilities?.currentViewController(),
            let browser = ApprovalBrowserController(address: url, launchCookie: cookie, answer: { [weak self] result in
              self?.approval = nil
              promise.resolve(result)
            }) else { return promise.resolve("failed") }
      let sheet = UINavigationController(rootViewController: browser)
      sheet.modalPresentationStyle = .formSheet
      sheet.presentationController?.delegate = browser
      self.approval = browser
      top.present(sheet, animated: true)
    }.runOnQueue(.main)

    AsyncFunction("closeSelfHostApproval") { self.approval?.close() }.runOnQueue(.main)

    /*
     * A LETTER'S FILE, WHERE THE PERSON PICKS: the document picker's export, of a copy under the clean name made
     * beside the cached one (the picker names the file by its own name). Both are the app's own temporary files;
     * `file-save.ts` removes the cached one, and the named copy goes here once the picker answered.
     */
    AsyncFunction("saveDocument") { (uri: String, name: String, _: String, promise: Promise) in
      guard self.exporting == nil, let source = URL(string: uri), source.isFileURL,
            let top = self.appContext?.utilities?.currentViewController() else { return promise.resolve("cancelled") }
      let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
      let named = folder.appendingPathComponent(name.isEmpty ? "attachment" : name)
      do {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: source, to: named)
      } catch {
        try? FileManager.default.removeItem(at: folder)
        return promise.reject("ERR_SAVE", "not staged")
      }
      let picker = UIDocumentPickerViewController(forExporting: [named], asCopy: true)
      let answer = ExportAnswer { saved in
        try? FileManager.default.removeItem(at: folder)
        self.exporting = nil
        promise.resolve(saved ? "saved" : "cancelled")
      }
      picker.delegate = answer
      self.exporting = answer
      top.present(picker, animated: true)
    }.runOnQueue(.main)

    /*
     * A LETTER'S FILE, IN THE SYSTEM'S VIEWER: Quick Look over the cached file (`file-show.ts` wrote it under the
     * cache's `shown` folder, of a listed type, and removes it once this answers). Nothing is shared or written
     * elsewhere; the viewer's own share sheet is the person's. Answered when Quick Look is dismissed.
     */
    AsyncFunction("showDocument") { (uri: String, _: String, promise: Promise) in
      guard self.looking == nil, let source = URL(string: uri), source.isFileURL,
            source.deletingLastPathComponent().deletingLastPathComponent().lastPathComponent == "shown",
            QLPreviewController.canPreview(source as QLPreviewItem),
            let top = self.appContext?.utilities?.currentViewController() else { return promise.resolve("noViewer") }
      let viewer = QLPreviewController()
      let answer = LookAnswer(source) {
        self.looking = nil
        promise.resolve("shown")
      }
      viewer.dataSource = answer
      viewer.delegate = answer
      self.looking = answer
      top.present(viewer, animated: true)
    }.runOnQueue(.main)

    // iOS has one web view, the system's; it always names a message's frame and origin.
    Function("webViewCheck") { ["installed": true, "major": nil, "listener": true, "sealed": true] as [String: Any?] }

    Function("stats") { ShellRuntime.snapshot() }

    Function("pageZoom") { ShellRuntime.zoom() }

    /* A draft's file is on its way to the server: the system's time to finish once the app is put away, given back as
       soon as nothing is. Told when the time is over, it ends here, and the upload goes on at the next opening. */
    Function("holdForFiles") { (on: Bool) in DispatchQueue.main.async { FileWork.shared.hold(on) } }

    /* Where a scope's keeper and the web view's data live: what the backup claim measures (Library/WebKit). */
    Function("storagePaths") { (scope: String) -> [String: String] in
      let library = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
      return ["keeper": Keeper.shared.pathOf(scope), "webData": library.appendingPathComponent("WebKit").path]
    }

    AsyncFunction("keeperScopes") { (promise: Promise) in Keeper.shared.run({ Keeper.shared.scopes() }) { promise.resolve($0) } }

    AsyncFunction("keeperForget") { (scope: String, promise: Promise) in
      Keeper.shared.run({ Keeper.shared.forget(scope) }) { promise.resolve($0) }
    }

    AsyncFunction("keeperErase") { (scope: String, promise: Promise) in
      Keeper.shared.run({ Keeper.shared.erase(scope) }) { promise.resolve($0) }
    }

    AsyncFunction("releaseCalendarErasure") { (scope: String, promise: Promise) in
      Keeper.shared.run({ Keeper.shared.releaseCalendarErasure(scope) }) { _ in promise.resolve(nil) }
    }

    AsyncFunction("fenceCalendarWipe") { (scope: String, promise: Promise) in
      Keeper.shared.run({ Keeper.shared.fenceCalendarWipe(scope) }) { promise.resolve($0) }
    }

    AsyncFunction("releaseCalendarWipe") { (scope: String, promise: Promise) in
      Keeper.shared.run({ Keeper.shared.releaseCalendarWipe(scope) }) { _ in promise.resolve(nil) }
    }

    AsyncFunction("prepareCalendarKeeper") { (promise: Promise) in
      Keeper.shared.run({ Keeper.shared.prepareCalendar() }) { promise.resolve($0) }
    }

    AsyncFunction("keeperKeep") { (scope: String, key: String, value: String?, promise: Promise) in
      Keeper.shared.run({ Keeper.shared.keep(scope, key, value) }) { promise.resolve($0) }
    }

    AsyncFunction("keeperKeptWords") { (scope: String, promise: Promise) in
      Keeper.shared.run({ Keeper.shared.kept(scope, strict: true)?.map { [$0.0, $0.1] } }) { promise.resolve($0) }
    }

    AsyncFunction("keeperKeptRows") { (scope: String, type: String, id: String, promise: Promise) in
      Keeper.shared.run({
        Keeper.shared.keptRows(scope, after: (type, id), strict: true)?.rows.map { ["type": $0.type, "id": $0.id, "json": $0.json] }
      }) { promise.resolve($0) }
    }

    AsyncFunction("keeperKeepRows") { (scope: String, rows: [[String: String]], promise: Promise) in
      let puts = rows.map { Keeper.Row(type: $0["type"] ?? "", id: $0["id"] ?? "", json: $0["json"] ?? "") }
      Keeper.shared.run({ Keeper.shared.keepRows(scope, puts, []) }) { promise.resolve($0) }
    }

    /* Every scope's copy and every cookie deleted: every live view down first, made again after. Answers what the
       store then reads: a record left is listed, with no count (the store gives none); the take-back judges it. */
    AsyncFunction("clearWebData") { (promise: Promise) in
      let live = ShellRuntime.live()
      for view in live { view.destroyWeb() }
      let store = WKWebsiteDataStore.default()
      let all = WKWebsiteDataStore.allWebsiteDataTypes()
      store.removeData(ofTypes: all, modifiedSince: .distantPast) {
        store.fetchDataRecords(ofTypes: all) { records in
          if !records.isEmpty { ShellRuntime.count("webDataRemains") }
          for view in live { view.rebuild() }
          let usage: Int? = records.isEmpty ? 0 : nil
          promise.resolve(["listed": !records.isEmpty, "usage": usage as Any])
        }
      }
    }.runOnQueue(.main)

    AsyncFunction("setFamilies") { (prefixes: [String]) -> Bool in
      Keeper.shared.families = prefixes.filter { !$0.isEmpty }
      return true
    }

    View(ShellView.self) {
      Events("onMessage", "onEpoch", "onLinkAsk", "onMailto", "onRefused")
      Prop("scope") { (view: ShellView, scope: String?) in view.setScope(scope) }
      Prop("door") { (view: ShellView, door: Bool?) in view.setDoor(door == true) }
      AsyncFunction("post") { (view: ShellView, epoch: String, json: String) in view.post(epoch, json) }
      AsyncFunction("openHeld") { (view: ShellView, token: String) -> Bool in view.openHeld(token) }.runOnQueue(.main)
    }
  }
}

/** The document picker's answer to one export, once. */
final class ExportAnswer: NSObject, UIDocumentPickerDelegate {
  private var done: ((Bool) -> Void)?

  init(_ done: @escaping (Bool) -> Void) { self.done = done }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    done?(!urls.isEmpty)
    done = nil
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    done?(false)
    done = nil
  }
}

/** Quick Look over one file, and its dismissal, once. */
final class LookAnswer: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
  private let item: URL
  private var done: (() -> Void)?

  init(_ item: URL, _ done: @escaping () -> Void) {
    self.item = item
    self.done = done
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { item as QLPreviewItem }

  func previewControllerDidDismiss(_ controller: QLPreviewController) {
    done?()
    done = nil
  }
}
