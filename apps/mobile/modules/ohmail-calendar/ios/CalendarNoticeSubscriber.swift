import ExpoModulesCore
import UIKit
import UserNotifications
import WidgetKit

final class CalendarNoticeDelegate: NSObject, UNUserNotificationCenterDelegate {
  static let shared = CalendarNoticeDelegate()

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler done: @escaping () -> Void
  ) {
    let request = response.notification.request
    guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
          request.identifier.hasPrefix(CalendarAlerts.head),
          let selection = request.content.userInfo["reminder"] as? String else { return done() }
    DispatchQueue.main.async {
      defer { done() }
      let scheme = Bundle.main.bundleIdentifier?.hasSuffix(".preview") == true ? "ohcal-preview" : "ohcal"
      guard let url = URL(string: "\(scheme)://calendar-widget/\(selection)") else { return }
      // Keep the link inside this app. Expo saves it for startup and delivers it to a running router.
      let app = UIApplication.shared
      _ = app.delegate?.application?(app, open: url, options: [:])
    }
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let request = notification.request
    guard request.identifier.hasPrefix(CalendarAlerts.head) else { return done([.banner, .list, .sound]) }
    done(CalendarAlerts.mayShow(request.content) ? [.banner, .list, .sound] : [])
  }
}

public class CalendarNoticeSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    UNUserNotificationCenter.current().delegate = CalendarNoticeDelegate.shared
    NotificationCenter.default.addObserver(
      forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main
    ) { _ in
      if CalendarStore.restoreWidgetProjection() { WidgetCenter.shared.reloadAllTimelines() }
    }
    return true
  }
}
