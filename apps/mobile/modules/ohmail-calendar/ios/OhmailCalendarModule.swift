import ExpoModulesCore
import Foundation
import LocalAuthentication
import UIKit
import WidgetKit

public final class OhmailCalendarModule: Module {
  private var admitted: String?
  private var writable: String?
  private var clearing = UUID()
  private var admission = UUID()
  private var mailPublication = UUID()

  public func definition() -> ModuleDefinition {
    Name("OhmailCalendar")

    Function("widgetAppLockEnabled") { WidgetAccounts.appLockEnabled() }

    AsyncFunction("setWidgetAppLock") { (enabled: Bool, promise: Promise) in
      DispatchQueue.main.async {
        guard WidgetAccounts.setAppLock(enabled) else { promise.resolve(false); return }
        self.mailPublication = UUID()
        let cleared = !enabled || (self.isMail ? MailWidgetStore.clear() : CalendarStore.clearWidgetProjection())
        WidgetCenter.shared.reloadAllTimelines()
        promise.resolve(cleared)
      }
    }

    AsyncFunction("authenticateWidgetAppLock") { (reason: String, promise: Promise) in
      let context = LAContext()
      guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { promise.resolve(false); return }
      context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in promise.resolve(ok) }
    }

    AsyncFunction("fenceWidgets") { (pairing: String, promise: Promise) in
      DispatchQueue.main.async {
        if self.admitted == pairing {
          self.admission = UUID()
          self.admitted = nil
          self.writable = nil
        }
        let cleared: Bool
        if self.isMail { cleared = MailWidgetStore.clearIfOwner(pairing) }
        else if let owner = CalendarStore.readLive()?.generation.pairing, owner != pairing { cleared = true }
        else { cleared = CalendarStore.clearWidgetProjection() }
        WidgetCenter.shared.reloadAllTimelines()
        promise.resolve(cleared)
      }
    }

    AsyncFunction("keep") { (pairing: String, record: String, publication: String?, promise: Promise) in
      DispatchQueue.main.async {
        guard UIApplication.shared.isProtectedDataAvailable, self.admitted == pairing, let publication = publication, self.writable == publication,
              let data = record.data(using: .utf8), let snapshot = CalendarRecord.read(data) else {
          promise.resolve(false); return
        }
        self.writable = nil
        guard let active = CalendarStore.publish(pairing, snapshot) else {
          self.clean { _ in promise.resolve(false) }
          return
        }
        WidgetCenter.shared.reloadAllTimelines()
        CalendarAlerts.arm(active.generation) { ok in
          self.finishArming(ok, active.generation, promise)
        }
      }
    }

    AsyncFunction("setWidgetAccounts") { (instances: [String]) -> Bool in
      let saved = WidgetAccounts.publish(instances)
      if saved { WidgetCenter.shared.reloadAllTimelines() }
      return saved
    }

    AsyncFunction("mailDetailsWanted") { (instance: String, promise: Promise) in
      DispatchQueue.main.async { self.widgetMailConsent(instance) { promise.resolve($0) } }
    }

    AsyncFunction("keepMail") { (instance: String, record: String?, promise: Promise) in
      DispatchQueue.main.async {
        guard !WidgetAccounts.appLockEnabled(), UIApplication.shared.isProtectedDataAvailable, self.admitted == instance else { promise.resolve(false); return }
        let admission = self.admission
        let publication = UUID()
        self.mailPublication = publication
        self.widgetMailConsent(instance) { allowDetails in
          guard self.admission == admission, self.mailPublication == publication, self.admitted == instance,
                !WidgetAccounts.appLockEnabled(), UIApplication.shared.isProtectedDataAvailable else {
            promise.resolve(false); return
          }
          let kept = MailWidgetStore.keep(instance, record, allowDetails: allowDetails)
          WidgetCenter.shared.reloadAllTimelines()
          promise.resolve(kept)
        }
      }
    }

    Function("mailTarget") { (instance: String, generation: String, action: String) -> String? in
      guard self.admitted == instance, CalendarStore.isInstance(instance) else { return nil }
      return MailWidgetStore.target(instance, generation, action)
    }

    Function("recordPath") { (pairing: String) -> String in CalendarStore.recordPath(pairing) }

    AsyncFunction("setLive") { (instance: String?, promise: Promise) in
      DispatchQueue.main.async {
        self.admission = UUID()
        let attempt = self.admission
        self.admitted = nil
        self.writable = nil
        if self.isMail {
          let cleared = instance.map { MailWidgetStore.clearIfForeign($0) } ?? MailWidgetStore.clear()
          WidgetCenter.shared.reloadAllTimelines()
          if cleared { self.admitted = instance }
          promise.resolve(cleared)
          return
        }
        if let instance = instance, UIApplication.shared.isProtectedDataAvailable, let active = CalendarStore.readLive(), active.generation.pairing == instance {
          // This call follows the selected profile check and the durable wipe drain.
          CalendarAlerts.clear { cleared in
            guard self.admission == attempt else { promise.resolve(false); return }
            guard cleared, CalendarStore.readLive()?.generation == active.generation else {
              self.finishArming(false, active.generation, promise)
              return
            }
            CalendarAlerts.arm(active.generation) { ok in
              guard self.admission == attempt else { promise.resolve(false); return }
              if ok {
                self.admitted = instance
                WidgetCenter.shared.reloadAllTimelines()
              }
              self.finishArming(ok, active.generation, promise)
            }
          }
        } else {
          self.clean { ok in
            guard self.admission == attempt else { promise.resolve(false); return }
            if ok && CalendarStore.isInstance(instance) { self.admitted = instance }
            promise.resolve(ok)
          }
        }
      }
    }

    AsyncFunction("forget") { (pairing: String, promise: Promise) in
      DispatchQueue.main.async {
        if self.isMail {
          let active = self.admitted
          if active == pairing { self.admission = UUID(); self.admitted = nil }
          let cleared = MailWidgetStore.clearIfOwner(pairing)
          WidgetCenter.shared.reloadAllTimelines()
          promise.resolve(cleared)
          return
        }
        if self.admitted == pairing { self.admitted = nil }
        if let active = CalendarStore.readLive(), active.generation.pairing != pairing {
          promise.resolve(CalendarStore.eraseInactive(pairing))
        } else {
          self.clean { promise.resolve($0) }
        }
      }
    }

    AsyncFunction("clear") { (pairing: String, publication: String, promise: Promise) in
      DispatchQueue.main.async {
        guard self.admitted == pairing else { promise.resolve(false); return }
        self.clean { ok in
          let allowed = ok && self.admitted == pairing
          self.writable = allowed ? publication : nil
          promise.resolve(allowed)
        }
      }
    }

    Function("dayTarget") { (pairing: String, selection: String) -> String? in
      let parts = selection.split(separator: "/", omittingEmptySubsequences: false)
      guard self.admitted == pairing, !WidgetAccounts.appLockEnabled(), parts.count == 2 else { return nil }
      guard parts[0] == widgetAccountTag(pairing) || self.legacyWidgetRecord(pairing, String(parts[0])) != nil else { return nil }
      let action = String(parts[1])
      if action == "invitations", (CalendarStore.readLive()?.snapshot.toAnswer ?? 0) > 0 { return action }
      if action.range(of: #"\Ad[0-9]{4}-[0-9]{2}-[0-9]{2}\z"#, options: .regularExpression) != nil {
        return String(action.dropFirst())
      }
      return action.range(of: #"\Am[0-9]{4}-[0-9]{2}-01\z"#, options: .regularExpression) == nil ? nil : action
    }

    Function("target") { (pairing: String, generation: String) -> [String: Any]? in
      guard self.admitted == pairing, !WidgetAccounts.appLockEnabled() else { return nil }
      let reminder = generation.split(separator: "/", omittingEmptySubsequences: false)
      if reminder.count == 4, reminder[1] == "r" { return self.reminderTarget(pairing, reminder) }
      if let event = CalendarStore.widgetEvent(pairing, generation) {
        return ["event": event.id, "startMs": NSNumber(value: event.start)]
      }
      let parts = generation.split(separator: "/")
      guard let id = parts.first, let snapshot = self.legacyWidgetRecord(pairing, String(id)) else { return nil }
      let event: CalEvent?
      if parts.count == 2, ["e", "j"].contains(String(parts[1].prefix(1))), let slot = Int(parts[1].dropFirst()) {
        let events = snapshot.days.flatMap { $0.events }
        event = events.indices.contains(slot) ? events[slot] : nil
      } else { event = CalendarStore.widgetOccurrence(snapshot) }
      guard let event = event, event.label.word != "busy",
            (event.endMs ?? event.startMs) >= Int64(Date().timeIntervalSince1970 * 1000) else { return nil }
      return ["event": event.eventId, "startMs": NSNumber(value: event.startMs)]
    }

    AsyncFunction("permission") { (promise: Promise) in CalendarAlerts.permission { promise.resolve($0) } }
    AsyncFunction("request") { (promise: Promise) in CalendarAlerts.request { promise.resolve($0) } }
  }

  private func reminderTarget(_ pairing: String, _ parts: [Substring]) -> [String: Any]? {
    guard parts[0] == widgetAccountTag(pairing), let start = Int64(parts[3]) else { return nil }
    let dayOnly: [String: Any] = ["event": NSNull(), "startMs": NSNumber(value: start)]
    guard let active = CalendarStore.readLive() else { return dayOnly }
    guard active.generation.pairing == pairing else { return nil }
    let snapshot = active.snapshot
    func matches(_ event: String, _ startMs: Int64) -> Bool {
      startMs == start && CalendarAlerts.reminderTag(pairing, event, start) == parts[2]
    }
    let day = snapshot.days.flatMap { $0.events }.first { matches($0.eventId, $0.startMs) }
    let alert = snapshot.alerts.first { matches($0.eventId, $0.startMs) }
    if day?.label.word == "busy" || alert?.label.word == "busy" { return dayOnly }
    guard let event = day?.eventId ?? alert?.eventId else { return dayOnly }
    return ["event": event, "startMs": NSNumber(value: start)]
  }

  private func legacyWidgetRecord(_ pairing: String, _ id: String) -> CalSnapshot? {
    guard let active = CalendarStore.readLive(), active.generation.pairing == pairing, active.generation.id == id,
          CalendarStore.widgetPresentation(accountTag: widgetAccountTag(pairing)) != nil else { return nil }
    return active.snapshot
  }

  private var isMail: Bool { Bundle.main.bundleIdentifier?.hasPrefix("app.ohmail") == true }

  private func widgetMailConsent(_ instance: String, _ complete: @escaping (Bool) -> Void) {
    guard #available(iOS 17.0, *), !WidgetAccounts.appLockEnabled(), admitted == instance, UIApplication.shared.isProtectedDataAvailable,
          LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return complete(false) }
    let expected = admission
    WidgetCenter.shared.getCurrentConfigurations { result in
      DispatchQueue.main.async {
        guard self.admission == expected, self.admitted == instance, !WidgetAccounts.appLockEnabled(), UIApplication.shared.isProtectedDataAvailable,
              LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return complete(false) }
        let wanted = (try? result.get())?.contains { info in
          guard ["ohmail.ohbox", "ohmail.later"].contains(info.kind),
                let choice = info.widgetConfigurationIntent(of: MailWidgetConfiguration.self) else { return false }
          return choice.account?.id == widgetAccountTag(instance) && choice.showDetails
        } == true
        complete(wanted)
      }
    }
  }

  private func finishArming(_ ok: Bool, _ generation: CalendarStore.Generation, _ promise: Promise) {
    if !ok && CalendarStore.readLive()?.generation == generation {
      clean { _ in promise.resolve(false) }
    } else {
      promise.resolve(ok)
    }
  }

  private func clean(_ completed: @escaping (Bool) -> Void) {
    writable = nil
    let current = UUID()
    clearing = current
    let revoked = CalendarStore.revoke()
    WidgetCenter.shared.reloadAllTimelines()
    CalendarAlerts.clear { cancelled in
      guard self.clearing == current else { completed(false); return }
      let erased = CalendarStore.eraseRecords()
      completed(revoked && cancelled && erased && CalendarStore.finishCleanup())
    }
  }
}
