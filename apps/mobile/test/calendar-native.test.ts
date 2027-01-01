/**
 * THE CALENDAR'S NATIVE MODULE, read as what it is built from: no Kotlin or Swift runs in this suite, and only a phone
 * shows an alert ringing or a widget drawn. What is held here is what the module declares and says:
 *
 *  · it is built for both systems, and declares on Android exactly its two receivers: the alarms' (this app's own)
 *    and the restart's (the system's two broadcasts that drop an app's alarms), and no exact alarm of its own;
 *  · it reads who is signed in through the gate's one text, held equal to the wake plugin's;
 *  · an alert's words are the catalogue's, in both languages, chosen by closed values: nothing of the record but the
 *    label reaches a notice, and nothing is logged, printed or sent;
 *  · a tapped alert opens the app at the event only under the pairing it was set for (the unlock rule).
 *
 * The rules themselves (the record read closed, the ringer's book, the slots, the check at firing, the lead's words,
 * the title's line) ran on a JVM over the shared tables in the change that made them; the Gradle build, the
 * emulator's legs and the Swift are owed proofs of that change.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { redirectSystemPath } from "../app/+native-intent";
import { describe, expect, it } from "vitest";
import { calendarWidgetSelection, captureInitialWidgetLink, mailWidgetSelection, readWidgetTarget, watchMailWidgetLinks, watchWidgetLinks, widgetGeneration } from "../src/calendar/opened";

const MODULE = fileURLToPath(new URL("../modules/ohmail-calendar/", import.meta.url));
const ANDROID = join(MODULE, "android/src/main");
const SOURCES = join(ANDROID, "java/app/ohmail/calendar");
const MESSAGES = fileURLToPath(new URL("../../../packages/app/messages/", import.meta.url));

/** The Kotlin without its comments, so what is asserted is what the code does. */
const code = (kotlin: string): string => kotlin.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const kotlin = (name: string): string => code(readFileSync(join(SOURCES, name), "utf8"));

describe("the calendar's module", () => {
  it("is built for both systems, as one module", () => {
    const config = JSON.parse(readFileSync(join(MODULE, "expo-module.config.json"), "utf8")) as Record<string, unknown>;
    expect(config).toMatchObject({
      platforms: ["android", "apple"],
      android: { modules: ["app.ohmail.calendar.OhmailCalendarModule"] },
      apple: { modules: ["OhmailCalendarModule"] },
    });
    expect(readFileSync(join(MODULE, "android/build.gradle"), "utf8")).toContain('namespace "app.ohmail.calendar"');
  });

  it("declares alarm and locale receivers, the widget configuration activity and no exact alarms", () => {
    const manifest = readFileSync(join(ANDROID, "AndroidManifest.xml"), "utf8").replace(/<!--[\s\S]*?-->/g, "");
    const receivers = [...manifest.matchAll(/<receiver\b([^>]*)>/g)].map((m) => m[1]!);
    expect(receivers.map((r) => /android:name="([^"]+)"/.exec(r)![1])).toEqual([
      "app.ohmail.calendar.WidgetLocaleReceiver", "app.ohmail.calendar.CalendarAlertReceiver", "app.ohmail.calendar.CalendarRestartReceiver",
    ]);
    for (const receiver of receivers.slice(0, 2)) expect(receiver).toContain('android:exported="false"');
    const actions = [...manifest.matchAll(/<action android:name="([^"]+)"/g)].map((m) => m[1]);
    expect(actions).toEqual([
      "android.appwidget.action.APPWIDGET_CONFIGURE", "android.intent.action.LOCALE_CHANGED",
      "android.intent.action.BOOT_COMPLETED", "android.intent.action.MY_PACKAGE_REPLACED",
    ]);
    expect([...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map((m) => m[1])).toEqual([
      "android.permission.RECEIVE_BOOT_COMPLETED",
    ]);
    expect(manifest).not.toMatch(/<service|<provider|EXACT_ALARM/);
    expect([...manifest.matchAll(/<activity android:name="([^"]+)"/g)].map((m) => m[1])).toEqual([
      "app.ohmail.calendar.WidgetConfigurationActivity",
    ]);
    // The restart's receiver does nothing for any other action.
    expect(kotlin("CalendarRestartReceiver.kt")).toContain(
      "if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return",
    );
  });

  it("reads who is signed in through the gate's one text", () => {
    const require = createRequire(import.meta.url);
    const plugin = require("../plugins/wake-push-renderer.js") as { gateSource(pkg: string): string };
    expect(readFileSync(join(SOURCES, "LiveInstanceGate.kt"), "utf8")).toBe(plugin.gateSource("app.ohmail.calendar"));
    const store = kotlin("CalendarStore.kt");
    expect(store).toContain("File(context.noBackupFilesDir, GENERATION_FILE)");
    expect(store).toContain("if (snapshot.hasTitles() || generation(context) != marker) return@locked null");
    expect(store).toContain("if (snapshot.hasTitles()) return false");
    expect(store).toContain("base.listFiles() ?: return false");
    const live = kotlin("CalendarLive.kt");
    expect(live).toContain("if (admitted != pairing || publication == null || writable != publication) return@locked false");
    const clearing = live.slice(live.indexOf("fun clear("), live.indexOf("private fun clean("));
    const locked = clearing.indexOf("if (blockedByDevice(context)) return@locked false");
    expect(locked, "a locked phone takes no new record, so it keeps the one it has").toBeGreaterThan(-1);
    expect(clearing.indexOf("writable = null")).toBeGreaterThan(locked);
    expect(clearing.indexOf("clean(context, pairing)")).toBeGreaterThan(locked);
    const cleanup = live.slice(live.indexOf("private fun clean("), live.indexOf("fun keep("));
    const revoke = cleanup.indexOf("val revoked = CalendarStore.revoke(context)");
    expect(revoke).toBeGreaterThan(-1);
    expect(cleanup.indexOf("CalendarAlarms.cancelAll(context)")).toBeGreaterThan(revoke);
    expect(cleanup.indexOf("CalendarWidgets.redrawAll(context, showTarget = false)")).toBeGreaterThan(revoke);
    const restart = live.slice(live.indexOf("fun restoreAlarms("), live.indexOf("fun allows("));
    expect(restart).toContain("if (admitted != null) return@locked");
    expect(restart, "only the record the marker names").toContain("val current = CalendarStore.active(context)");
    expect(restart).toContain("CalendarAlarms.arm(context, current.generation, current.snapshot.alerts,");
    expect(restart).toContain("if (!restored) CalendarAlarms.cancelAll(context)");
  });

  it("asks at firing before anything is drawn, and draws for the pairing the alarm was set for", () => {
    const receiver = kotlin("CalendarAlertReceiver.kt");
    const ask = receiver.indexOf("if (current.generation != generation) return@locked");
    const decide = receiver.indexOf("CalendarRing.decide(");
    const post = receiver.indexOf("CalendarAlertPoster.post(");
    expect(receiver, "the system may have ended the app: no page has told who is signed in")
      .toContain("if (!CalendarLive.mayRing(generation.pairing)) return@locked");
    expect(kotlin("CalendarLive.kt")).toContain("pairing != leaving && (admitted == null || admitted == pairing)");
    expect(ask).toBeGreaterThan(-1);
    expect(decide).toBeGreaterThan(ask);
    expect(post).toBeGreaterThan(decide);
    expect(kotlin("CalendarRing.kt")).toContain("if (!LiveInstanceGate.mayDraw(kept, pairing) || record == null) return null");
  });

  it("logs, prints and sends nothing", () => {
    const names = readdirSync(SOURCES).filter((n) => n.endsWith(".kt"));
    expect(names.length).toBeGreaterThanOrEqual(10);
    for (const name of names) {
      expect(kotlin(name), name).not.toMatch(/\bLog\.|println|System\.out|URL\(|HttpURLConnection|Socket\(|setAlarmClock/);
    }
  });
});

/** A resource file's strings and plurals, by name. */
function resources(xml: string) {
  const text = xml.replace(/<!--[\s\S]*?-->/g, "");
  const unescape = (s: string) => s.replace(/\\(['"])/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const strings = Object.fromEntries([...text.matchAll(/<string name="(\w+)">([^<]*)<\/string>/g)].map((m) => [m[1]!, unescape(m[2]!)]));
  const plurals = Object.fromEntries([...text.matchAll(/<plurals name="(\w+)">([\s\S]*?)<\/plurals>/g)].map((m) => [
    m[1]!, Object.fromEntries([...m[2]!.matchAll(/<item quantity="(\w+)">([^<]*)<\/item>/g)].map((i) => [i[1]!, unescape(i[2]!)])),
  ]));
  return { strings, plurals };
}

/** An ICU plural's arms, each with the number written as Android writes it. */
const arms = (icu: string): Record<string, string> =>
  Object.fromEntries([...icu.matchAll(/(\w+) \{([^{}]*)\}/g)].map((m) => [m[1]!, m[2]!.replaceAll("#", "%d")]));

describe("an alert's words, one for one the catalogue's", () => {
  const json = (name: string) => JSON.parse(readFileSync(join(MESSAGES, name), "utf8")) as Record<string, Record<string, unknown>>;
  for (const [language, dir] of [["en", "values"], ["de", "values-de"]] as const) {
    it(`${language}: the channel's name, the label's two words and every lead's sentence`, () => {
      const said = (json(`frame.${language}.json`).frame as Record<string, Record<string, string>>).systemNotice!;
      const { strings, plurals } = resources(readFileSync(join(ANDROID, "res", dir, "strings.xml"), "utf8"));
      const pick = (icu: string) => { const a = arms(icu); return { one: a.one!, other: a.other! }; };
      expect(strings).toMatchObject({
        ohcal_alert_channel: (json(`calendar.${language}.json`).calendar as Record<string, string>).landmark,
        ohcal_alert_busy: said.alertBusy, ohcal_alert_event: said.alertEvent, ohcal_alert_now: said.alertNow,
        ohcal_alert_today: said.alertToday, ohcal_alert_tomorrow: said.alertTomorrow,
        ohcal_alert_all_days: said.alertAllDays!.replace("{count}", "%d"),
      });
      expect(plurals).toMatchObject({
        ohcal_alert_minutes: pick(said.alertMinutes!), ohcal_alert_hours: pick(said.alertHours!),
        ohcal_alert_days: pick(said.alertDays!), ohcal_alert_weeks: pick(said.alertWeeks!),
        ohcal_alert_all_weeks: pick(said.alertAllWeeks!),
      });
    });
  }

  it("both languages hold the same names, and the alert's poster asks for those alone, by closed words", () => {
    const en = resources(readFileSync(join(ANDROID, "res/values/strings.xml"), "utf8"));
    const de = resources(readFileSync(join(ANDROID, "res/values-de/strings.xml"), "utf8"));
    expect(Object.keys(de.strings).sort()).toEqual(Object.keys(en.strings).sort());
    expect(Object.keys(de.plurals).sort()).toEqual(Object.keys(en.plurals).sort());
    const poster = kotlin("CalendarAlertPoster.kt");
    const asked = new Set([...poster.matchAll(/\bR\.(string|plurals)\.(ohcal_alert_\w+)/g)].map((m) => `${m[1]}.${m[2]}`));
    expect(asked).toEqual(new Set(["string.ohcal_alert_channel"]));
    const post = poster.slice(poster.indexOf("fun post("));
    expect(post).not.toMatch(/"[^"\n]*\$|"\s*\+|\+\s*"|String\.format|\.format\(/);
    expect(post.match(/setContentText\(calendar\)/g)).toHaveLength(2);
    expect(post.match(/setShowWhen\(false\)/g)).toHaveLength(2);
    expect(post).not.toMatch(/setContentTitle|startMs|eventId|alert\.label|alert\.leadMin/);
    expect(poster).not.toMatch(/setContentText\([^)]*label|setSubText|setContentInfo|setTicker|addAction|setLargeIcon/);
  });
});

describe("the calendar app's widget on Android", () => {
  const RES = join(ANDROID, "res");
  const layout = (name: string) => readFileSync(join(RES, "layout", `${name}.xml`), "utf8").replace(/<!--[\s\S]*?-->/g, "");

  it("is drawn with the system's own parts only: the views an app widget may hold", () => {
    for (const name of readdirSync(join(RES, "layout"))) {
      const elements = new Set([...layout(name.replace(/\.xml$/, "")).matchAll(/<(\w+)[\s>]/g)].map((m) => m[1]!));
      expect([...elements].filter((e) => !["LinearLayout", "FrameLayout", "TextView", "ImageView", "include", "xml"].includes(e)), name).toEqual([]);
    }
    expect(readdirSync(join(RES, "layout")).sort()).toEqual([
      "ohcal_widget_disconnected.xml", "ohcal_widget_month.xml", "ohcal_widget_next.xml", "ohcal_widget_next_compact.xml",
      "ohcal_widget_today.xml", "ohcal_widget_today_short.xml", "ohcal_widget_week.xml",
      "ohmail_widget_doorbell.xml", "ohmail_widget_mail.xml", "ohmail_widget_mail_disconnected.xml", "ohmail_widget_mail_face.xml",
      "ohmail_widget_mail_rows.xml", "ohmail_widget_mail_strip.xml", "ohmail_widget_mail_wide.xml", "ohmail_widget_strip_item.xml",
    ]);
    const disconnected = layout("ohmail_widget_mail_disconnected");
    expect(disconnected).toContain("@+id/mail_widget_connect");
    expect(disconnected).not.toMatch(/<include|mail_widget_(?:count|details|rows)/);
    expect(layout("ohcal_widget_disconnected")).toContain("@+id/ohcal_connect");
    expect(layout("ohcal_widget_disconnected")).not.toMatch(/<include|ohcal_[ntwm]_(?:r|date|line)/);
  });

  it("has the four studio sizes, can resize, and stays off the lock screen", () => {
    const sizes: Record<string, [string, string]> = {
      next: ["2", "2"], month: ["3", "2"], today: ["4", "2"], week: ["4", "2"],
    };
    for (const [kind, [w, h]] of Object.entries(sizes)) {
      const info = readFileSync(join(RES, "xml", `ohcal_widget_${kind}_info.xml`), "utf8");
      expect(info, kind).toContain(`android:initialLayout="@layout/ohcal_widget_${kind}"`);
      expect(info, kind).toContain(`android:targetCellWidth="${w}"`);
      expect(info, kind).toContain(`android:targetCellHeight="${h}"`);
      expect(info, kind).toContain('android:resizeMode="horizontal|vertical"');
      expect(info, kind).toContain('android:configure="app.ohmail.calendar.WidgetConfigurationActivity"');
      expect(info, kind).toContain('android:widgetCategory="home_screen|not_keyguard"');
    }
  });

  it("speaks the catalogue's words, in both languages, and one language at a time", () => {
    const json = (name: string) => JSON.parse(readFileSync(join(MESSAGES, name), "utf8")) as Record<string, Record<string, unknown>>;
    for (const [language, dir] of [["en", "values"], ["de", "values-de"]] as const) {
      const { strings } = resources(readFileSync(join(RES, dir, "strings.xml"), "utf8"));
      const later = json(`frame.${language}.json`).rail!.replyLater;
      const names = resources(readFileSync(join(RES, dir, "widget_names.xml"), "utf8")).strings;
      expect(names.ohmail_widget_answer_later).toBe(later);
      expect(names.ohmail_widget_later).toBe(`${later} %d`);
      const swift = readFileSync(join(MODULE, "ios-widget/OhmailWidget.swift"), "utf8");
      const labels = /case \.later: return WidgetWords\.text\("([^"]+)", "([^"]+)"\)/.exec(swift);
      expect(labels?.[language === "en" ? 1 : 2]).toBe(later);
      const footer = /footerItem\(WidgetWords\.text\("([^"]+)", "([^"]+)"\), data\.later, "later"\)/.exec(swift);
      expect(footer?.[language === "en" ? 1 : 2]).toBe(later);
      const agenda = json(`agenda.${language}.json`).agenda as Record<string, string>;
      const calmail = json(`calmail.${language}.json`).calmail as Record<string, string>;
      const month = json(`month.${language}.json`).month as Record<string, string>;
      const view = (json(`calsettings.${language}.json`).calsettings as Record<string, Record<string, string>>).view!;
      expect(strings, language).toMatchObject({
        ohcal_widget_language: language,
        ohcal_widget_now: calmail.now, ohcal_widget_to_answer: calmail.toAnswer,
        ohcal_widget_until: agenda.until!.replace("{time}", "%1$s"), ohcal_widget_nothing: agenda.nothing,
        ohcal_widget_more: month.more!.replace("{count}", "%d"),
        ohcal_widget_month: agenda.month, ohcal_widget_today: (json(`calendar.${language}.json`).calendar as Record<string, string>).today,
        ohcal_widget_week: view.week,
      });
    }
  });

  it("draws a calendar snapshot only for the configured, admitted pairing on the home screen", () => {
    const widgets = kotlin("CalendarWidgets.kt");
    const draw = widgets.slice(widgets.indexOf("fun redrawAll("), widgets.indexOf("private const val BINDING"));
    expect(draw).toContain("CalendarLive.widgetPresentation(context, proposed)");
    expect(draw).toContain("bound == pairing");
    expect(draw).toContain("val record = if (allowed) current?.snapshot else null");
    expect(draw).toContain("category == AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN");
    expect(draw).not.toMatch(/eventId|label|startMs|toAnswer/);
    expect(widgets).not.toMatch(/OhmailEngine|fetch\(|http|token|SecureStore|SQLite/i);
    expect(kotlin("CalendarLive.kt")).toContain("CalendarWidgets.redrawAll(context, showTarget = false)");
    const publishing = kotlin("CalendarLive.kt");
    const drawReplacement = publishing.indexOf("CalendarWidgets.redrawAll(context, proposed = generation)");
    expect(drawReplacement).toBeGreaterThan(-1);
    expect(publishing.indexOf("CalendarStore.activate(context, generation, showWidget)")).toBeGreaterThan(drawReplacement);
    expect(publishing).toContain("if (!published) clean(context, pairing)");
    expect(kotlin("CalendarLive.kt")).toContain("CalendarStore.presentation(context)");
    expect(widgets).toContain("CalendarLive.redrawAdmitted(context)");
    expect(widgets).toContain("override fun onAppWidgetOptionsChanged(");
    expect(draw).toContain("success = false");
  });
});

/** The Swift without its comments. */
const swift = (name: string): string =>
  readFileSync(join(MODULE, "ios", name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the iPhone's alerts", () => {
  it("set ahead whole: the calendar's pending requests removed first, then the set's alerts still ahead, at most 64", () => {
    const alerts = swift("CalendarAlerts.swift");
    const arm = alerts.slice(alerts.indexOf("static func arm("), alerts.indexOf("static func mayShow("));
    expect(alerts).toContain("center.removePendingNotificationRequests(withIdentifiers: ours(");
    expect(alerts).toContain("center.getPendingNotificationRequests { remaining in");
    expect(arm).toContain("active.snapshot.alerts.filter { $0.atMs > now }.prefix(pendingMax)");
    expect(arm).toContain("guard CalendarStore.readLive()?.generation == expected");
    expect(alerts).toContain("static let pendingMax = 64");
    expect(arm).toContain('content.body = CalendarWords.widget("calendar")');
    expect(arm).not.toMatch(/eventId|alert\.label|alert\.leadMin|content\.title|subtitle|attachments|categoryIdentifier/);
    const module = swift("OhmailCalendarModule.swift");
    const clean = module.slice(module.indexOf("private func clean("));
    const revoke = clean.indexOf("CalendarStore.revoke()");
    expect(revoke).toBeGreaterThan(-1);
    expect(clean.indexOf("CalendarAlerts.clear")).toBeGreaterThan(revoke);
    expect(clean).toContain("completed(revoked && cancelled && erased && CalendarStore.finishCleanup())");
    const store = swift("CalendarStore.swift");
    expect(store).toContain("!cleanupPending(local)");
    expect(store).toContain("!snapshot.hasTitles, marker(local) == before, marker(group) == id");
    expect(store).toContain("guard !snapshot.hasTitles, isInstance(pairing)");
    expect(store).toContain(".completeFileProtectionUntilFirstUserAuthentication");
    expect(store).not.toContain("if root == nil");
  });

  it("asks again where the system lets it (the app in front), and clears pending and delivered alike", () => {
    const delegate = swift("CalendarNoticeSubscriber.swift");
    expect(delegate).toContain("done(CalendarAlerts.mayShow(request.content) ? [.banner, .list, .sound] : [])");
    const alerts = swift("CalendarAlerts.swift");
    expect(alerts).toContain("CalendarStore.readLive()?.generation.id == generation");
    expect(alerts).toContain("CalendarStore.readLive()?.generation == expected");
    expect(alerts).toContain("ours(visible.map { $0.request.identifier }).isEmpty");
    expect(alerts).toContain("center.removeDeliveredNotifications(withIdentifiers: ours(shown.map { $0.request.identifier }))");
    // No mail notice on the iPhone: the module posts nothing but the calendar's own requests, all under one head.
    expect(alerts.match(/UNNotificationRequest\(/g)).toHaveLength(1);
    const config = JSON.parse(readFileSync(join(MODULE, "expo-module.config.json"), "utf8")) as { apple: { appDelegateSubscribers: string[] } };
    expect(config.apple.appDelegateSubscribers).toEqual(["CalendarNoticeSubscriber"]);
  });

  it("speaks the catalogue's words, the same as Android's", () => {
    const text = swift("CalendarWords.swift");
    const tableOf = (language: string) => {
      const at = text.indexOf(`"${language}": [`);
      const body = text.slice(at, text.indexOf("],", at));
      return Object.fromEntries([...body.matchAll(/"([\w.]+)": "([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));
    };
    for (const [language, dir] of [["en", "values"], ["de", "values-de"]] as const) {
      const { strings, plurals } = resources(readFileSync(join(ANDROID, "res", dir, "strings.xml"), "utf8"));
      const table = tableOf(language);
      // The widget's words: Android's, the place of the one text written as Swift writes it.
      expect(Object.fromEntries(Object.entries(table).filter(([k]) => k.startsWith("widget.")))).toEqual({
        "widget.now": strings.ohcal_widget_now, "widget.until": strings.ohcal_widget_until!.replace("%1$s", "%@"),
        "widget.more": strings.ohcal_widget_more, "widget.toAnswer": strings.ohcal_widget_to_answer,
        "widget.nothing": strings.ohcal_widget_nothing, "widget.calendar": strings.ohcal_alert_channel,
        "widget.month": strings.ohcal_widget_month, "widget.today": strings.ohcal_widget_today,
        "widget.week": strings.ohcal_widget_week,
      });
      expect(Object.fromEntries(Object.entries(table).filter(([k]) => !k.startsWith("widget."))), language).toEqual({
        busy: strings.ohcal_alert_busy, event: strings.ohcal_alert_event, now: strings.ohcal_alert_now,
        "minutes.one": plurals.ohcal_alert_minutes!.one, "minutes.other": plurals.ohcal_alert_minutes!.other,
        "hours.one": plurals.ohcal_alert_hours!.one, "hours.other": plurals.ohcal_alert_hours!.other,
        "days.one": plurals.ohcal_alert_days!.one, "days.other": plurals.ohcal_alert_days!.other,
        "weeks.one": plurals.ohcal_alert_weeks!.one, "weeks.other": plurals.ohcal_alert_weeks!.other,
        today: strings.ohcal_alert_today, tomorrow: strings.ohcal_alert_tomorrow, allDays: strings.ohcal_alert_all_days,
        "allWeeks.one": plurals.ohcal_alert_all_weeks!.one, "allWeeks.other": plurals.ohcal_alert_all_weeks!.other,
      });
    }
  });

  it("asks the system for the calendar's alerts only where the page asks, and Android keeps its own way", async () => {
    const { askNoticePermission, noticePermission } = await import("../src/shell/doors");
    const asked: string[] = [];
    const host = (platform: string) => ({
      platform, apiLevel: platform === "android" ? 34 : 0,
      permissionGranted: async () => false, switchOn: async () => null,
      request: async () => (asked.push(`${platform} host`), "granted" as const),
      readAsked: async () => false, writeAsked: async () => {},
    });
    const local = {
      permission: async () => (asked.push("local read"), "default" as const),
      request: async () => (asked.push("local ask"), "granted" as const),
    };
    expect(await noticePermission(host("ios"), local)).toBe("default");
    expect(asked).toEqual(["local read"]);
    expect(await askNoticePermission(host("ios"), local)).toBe("granted");
    expect(asked).toEqual(["local read", "local ask"]);
    expect(await noticePermission(host("ios"), null)).toBe("unsupported");
    expect(await noticePermission(host("ios"), {})).toBe("unsupported");
    expect(await askNoticePermission(host("android"), local)).toBe("granted");
    expect(asked).toEqual(["local read", "local ask", "android host"]);
  });
});

describe("a tapped calendar widget", () => {
  it("accepts exactly the event and occurrence returned through the native door", () => {
    const target = { event: "ev-weekly", startMs: 1700000000000 };
    expect(readWidgetTarget(target)).toEqual(target);
    for (const raw of [
      null, undefined, "ev-weekly", [target.event, target.startMs], { event: target.event },
      { startMs: target.startMs }, { ...target, event: "ev weekly" }, { ...target, event: "e".repeat(129) },
      { ...target, pairing: "foreign" }, { ...target, event: 7 }, { ...target, startMs: -1 },
      { ...target, startMs: 0.5 }, Object.create(target),
    ]) expect(readWidgetTarget(raw)).toBeNull();
  });

  it("exposes only the opaque generation in a URL of this app", () => {
    const id = "00000001-0000-4000-8000-000000000000";
    expect(widgetGeneration(`ohcal://calendar-widget/${id}`, "ohcal")).toBe(id);
    expect(widgetGeneration(`ohcal://calendar-widget/${id}`, "ohcal-preview")).toBeNull();
    expect(widgetGeneration(`ohcal://calendar-widget/${id}/different`, "ohcal")).toBeNull();
    expect(widgetGeneration(`ohcal://calendar-widget/${id}?event=different`, "ohcal")).toBeNull();
    expect(widgetGeneration(null, "ohcal")).toBeNull();
  });
});

describe("private calendar system surfaces", () => {
  it("explicitly excludes all four providers from the keyguard and protects widget data before the first unlock on iOS", () => {
    for (const kind of ["next", "month", "today", "week"]) {
      const xml = readFileSync(join(ANDROID, "res/xml", `ohcal_widget_${kind}_info.xml`), "utf8");
      expect(xml).toContain('android:widgetCategory="home_screen|not_keyguard"');
    }
    const plugin = readFileSync(new URL("../plugins/calendar-native.js", import.meta.url), "utf8");
    expect(plugin).toContain("com.apple.developer.default-data-protection");
    expect(plugin).toContain("<string>NSFileProtectionCompleteUntilFirstUserAuthentication</string>");
  });

  it("keeps private event details out of system-scheduled notifications and WidgetKit", () => {
    const widget = readFileSync(join(MODULE, "ios-widget/OhcalWidget.swift"), "utf8");
    expect(widget).not.toMatch(/CalendarStore\.readLive|CalendarWords\.title|toAnswer|startMs/);
    expect(widget).toContain("CalendarStore.widgetPresentation(accountTag: $0)");
    expect(widget).toContain(".privacySensitive()");
    const store = swift("CalendarStore.swift");
    const projection = store.slice(store.indexOf("struct CalendarWidgetData"), store.indexOf("enum CalendarStore"));
    expect(projection).not.toMatch(/eventId|label|scope|pairing|alert|callLink/);
    expect(projection).toContain("let title: String?");
    expect(store).toContain("title: event.widget?.title");
    expect(store).toContain("marker(directory) == before");
    expect(swift("CalendarAlerts.swift")).not.toMatch(/content\.title\s*=\s*CalendarWords\.title|content\.body\s*=\s*body/);
    expect(kotlin("CalendarAlertPoster.kt")).not.toMatch(/setContentTitle\(title|setContentText\(body\)|setWhen\(alert/);
  });

  it("uses an immutable occurrence shortcut on both platforms", () => {
    const widget = readFileSync(join(MODULE, "ios-widget/OhcalWidget.swift"), "utf8");
    expect(widget).toContain(".widgetURL(");
    expect(kotlin("CalendarWidgets.kt")).toContain("PendingIntent.FLAG_IMMUTABLE");
    expect(kotlin("CalendarWidgets.kt")).not.toContain("FLAG_UPDATE_CURRENT");
  });

  it("reads through the admitted facade without adding an importer exception", () => {
    const shim = readFileSync(new URL("../src/calendar/record.ts", import.meta.url), "utf8");
    const guards = readFileSync(new URL("./privacy.test.ts", import.meta.url), "utf8");
    expect(shim).toContain('from "../state/surface"');
    expect(guards).not.toContain('"src/calendar/record.ts"');
  });
});

it("sets the reminders again after a restart or an update, and redraws the eligible local presentation", () => {
  const receiver = kotlin("CalendarRestartReceiver.kt");
  expect(receiver).toContain("CalendarLive.restoreAlarms(app)");
  expect(receiver).toContain("CalendarLive.redrawAdmitted(app)");
  expect(receiver).toContain("MailWidgets.redraw(app)");
});

it("delivers the immutable generation as an explicit Android VIEW intent to the app activity", () => {
  const widgets = kotlin("CalendarWidgets.kt");
  expect(widgets).toContain("Intent(Intent.ACTION_VIEW, target)");
  expect(widgets).toContain(".setComponent(activity)");
  expect(widgets).toContain('authority("calendar-widget").appendPath(generation)');
  expect(widgets).toContain("getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE)");
});

const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const android = "modules/ohmail-calendar/android/src/main/";
const ios = "modules/ohmail-calendar/ios/";
const generation = "00000001-0000-4000-8000-000000000000";

describe("phone widget review regressions", () => {
  it("wires the snapshot and shortcut into the native mail surface", () => {
    /* The shared views publish the mail widget's snapshot through the shell, and its taps come back to the page. */
    expect(read("src/shell/ShellScreen.tsx")).toContain("publishMailWidget(session.profile.id, a.snapshot)");
    expect(read("src/shell/ShellScreen.tsx")).toContain("watchMailWidgetLinks(");
    expect(read("src/net/connection.tsx")).toContain("calendar: calendarLifecycle()");
  });

  it("erases account content before redrawing when Android App Lock is enabled", () => {
    const observer = kotlin("CalendarLive.kt");
    const lock = observer.slice(observer.indexOf("fun setAppLock("), observer.indexOf("fun fenceWidgets("));
    const state = lock.indexOf("WidgetProfiles.setAppLock(context, enabled)");
    expect(state).toBeGreaterThanOrEqual(0);
    expect(lock.indexOf("MailWidgets.clear(context)")).toBeGreaterThan(state);
    expect(lock.indexOf("clearWidgetContent(context)")).toBeGreaterThan(state);
    expect(lock.indexOf("CalendarWidgets.redrawAll(context, showTarget = false)")).toBeGreaterThan(lock.indexOf("clearWidgetContent(context)"));
  });

  it("requires a durable iOS mail marker and revokes it before erasing the files", () => {
    const store = read(ios + "MailWidgetStore.swift");
    const present = store.slice(store.indexOf("static func presentation"), store.indexOf("static func clear"));
    expect(present).toContain("publishedGeneration(shared)");
    const clear = store.slice(store.indexOf("static func clear(shared:"), store.indexOf("static func clearIfForeign"));
    expect(clear.indexOf("mark(nil, at: shared)")).toBeGreaterThanOrEqual(0);
    expect(clear.indexOf("try removeItem")).toBeGreaterThan(clear.indexOf("mark(nil, at: shared)"));
  });

  it("can route Month and Invitations through an authorised widget generation", () => {
    expect(calendarWidgetSelection(generation + "/m2026-11-01")).toBe(true);
    expect(calendarWidgetSelection(generation + "/invitations")).toBe(true);
    expect(calendarWidgetSelection(generation + "/j0")).toBe(true);
    expect(calendarWidgetSelection(generation + "/j36")).toBe(false);
  });

  it("keeps Month at three columns and lets the launcher resize supported widgets", () => {
    const info = read(android + "res/xml/ohcal_widget_month_info.xml");
    expect(info).toContain('android:targetCellWidth="3"');
    expect(info).toContain('android:resizeMode="horizontal|vertical"');
    expect(kotlin("OhmailCalendarModule.kt")).toContain("ACTION_LOCALE_CHANGED");
  });
});

it("holds each cold widget destination until the admitted surface takes it", () => {
  const calendar = generation + "/d2026-11-28";
  const mail = { generation, action: "r0" };
  expect(redirectSystemPath({ path: "ohcal://calendar-widget/" + calendar, initial: true })).toBe("/");
  expect(redirectSystemPath({ path: "ohmail://mail-widget/" + generation + "/r0", initial: true })).toBe("/");
  expect(redirectSystemPath({ path: "ohmail://compose", initial: true })).toBe("ohmail://compose");
  // A widget with nothing to show opens the app as its icon does: at its start, or where it stands.
  for (const path of ["ohcal://door", "ohmail://door", "ohmail:///door", "/door"]) {
    expect([true, false].map((initial) => redirectSystemPath({ path, initial })), path).toEqual(["/", ""]);
  }
  watchWidgetLinks(() => false)();
  watchMailWidgetLinks(() => false)();
  const calendarOpened: string[] = [];
  const mailOpened: unknown[] = [];
  watchWidgetLinks((next) => { calendarOpened.push(next); })();
  watchMailWidgetLinks((next) => { mailOpened.push(next); })();
  watchWidgetLinks((next) => { calendarOpened.push(next); })();
  watchMailWidgetLinks((next) => { mailOpened.push(next); })();
  expect(calendarOpened).toEqual([calendar]);
  expect(mailOpened).toEqual([mail]);
});

it("recovers the native cold URL when router startup has already fallen back to the root", async () => {
  const opened = await import("../src/calendar/opened");
  const url = "ohcal://calendar-widget/" + generation + "/d2026-11-29";
  const delivered: string[] = [];
  const stop = watchWidgetLinks((next) => { delivered.push(next); });
  expect(redirectSystemPath({ path: "ohcal:///", initial: true })).toBe("ohcal:///");
  expect(opened.captureInitialWidgetLink(url)).toBe(true);
  expect(redirectSystemPath({ path: url, initial: true })).toBe("/");
  expect(delivered).toEqual([generation + "/d2026-11-29"]);
  stop();
  expect(read("app/_layout.tsx")).toContain("recoverWidgetLaunch()");
  const lifecycle = read("src/calendar/calendar-native.ts");
  const open = lifecycle.slice(lifecycle.indexOf("open: async"), lifecycle.indexOf("revoke:"));
  expect(open.indexOf("recoverWidgetLaunch()")).toBeGreaterThanOrEqual(0);
  expect(open.indexOf("admission.open(native, instance)")).toBeGreaterThan(open.indexOf("recoverWidgetLaunch()"));
  expect(kotlin("OhmailCalendarModule.kt")).toContain("appContext.currentActivity?.intent?.dataString");
});

it("makes the widget intent current before dispatching it into a restored Android task", () => {
  const plugin = createRequire(import.meta.url)("../plugins/calendar-native.js");
  const activity = `class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }
}`;
  const generated = plugin.keepActivityIntent(activity);
  expect(generated).toMatch(/onNewIntent\(intent: android\.content\.Intent\) \{\s*setIntent\(intent\)\s*super\.onNewIntent\(intent\)/);
  // A restored activity forgets the tap it was once opened with, before anything reads its intent.
  expect(generated).toMatch(/onCreate\(savedInstanceState: Bundle\?\) \{\s*if \(savedInstanceState != null && intent\?\.data\?\.host in setOf\("calendar-widget", "mail-widget"\)\) intent\.data = null\s*super\.onCreate/);
  expect(plugin.keepActivityIntent(generated)).toBe(generated);
  const recovery = read("src/calendar/calendar-native.ts");
  expect(recovery).toContain("calendarNative()?.widgetLaunchUrl?.() ?? linking?.getLinkingURL()");
});


it("keeps Android previews neutral while the app lock is enabled, including after restart", () => {
  const profile = kotlin("WidgetConfigurationActivity.kt");
  const live = kotlin("CalendarLive.kt");
  const mail = kotlin("MailWidgets.kt");
  expect(profile).toContain('putBoolean("appLock", enabled).commit()');
  expect(live).toContain("if (!WidgetProfiles.previewAllowed(context)) return@locked null");
  expect(mail).toContain("WidgetProfiles.previewAllowed(context)");
  const toggle = live.slice(live.indexOf("fun setAppLock("), live.indexOf("fun widgetPresentation("));
  expect(toggle.indexOf("WidgetProfiles.setAppLock(context, enabled)")).toBeGreaterThanOrEqual(0);
  expect(toggle.indexOf("MailWidgets.clear(context)")).toBeGreaterThan(toggle.indexOf("WidgetProfiles.setAppLock(context, enabled)"));
  expect(toggle).toContain("CalendarWidgets.redrawAll(context, showTarget = false)");
});

it("uses the app group's durable app-lock setting in both WidgetKit readers", () => {
  const module = read(ios + "OhmailCalendarModule.swift");
  const calendar = read(ios + "CalendarStore.swift");
  const mail = read(ios + "MailWidgetStore.swift");
  expect(module).toContain("WidgetAccounts.setAppLock(enabled)");
  expect(module).toContain("CalendarStore.clearWidgetProjection()");
  expect(calendar).toContain("!WidgetAccounts.appLockEnabled()");
  expect(mail).toContain("!WidgetAccounts.appLockEnabled(");
  expect(read("app/_layout.tsx")).toContain("<AppLockGate>");
  for (const name of ["setWidgetAppLock", "fenceWidgets", "forget"]) {
    const start = module.indexOf(`AsyncFunction("${name}")`);
    expect(start).toBeGreaterThanOrEqual(0);
    const operation = module.slice(start).split(/\n    (?:AsyncFunction|Function)\("/)[0]!;
    const clear = operation.indexOf(name === "setWidgetAppLock" ? "MailWidgetStore.clear()" : "MailWidgetStore.clearIfOwner(pairing)");
    expect(clear).toBeGreaterThanOrEqual(0);
    expect(operation.indexOf("WidgetCenter.shared.reloadAllTimelines()")).toBeGreaterThan(clear);
  }
});

it("fences widget presentation before a removal can be left pending across process death", () => {
  const pairing = read("src/net/pairing.ts");
  const remove = pairing.slice(pairing.indexOf("async function finishProfileForget("), pairing.indexOf("async function finishProfileForget(") + 4200);
  const fence = remove.indexOf("env.calendar.fenceWidgets(profileId)");
  const debt = remove.indexOf("env.profiles.markPendingWipe(");
  expect(fence).toBeGreaterThanOrEqual(0);
  expect(debt).toBeGreaterThan(fence);
});

it("publishes no account content when Android authorizes no persisted preview", () => {
  const calendar = kotlin("CalendarWidgets.kt");
  const mail = kotlin("MailWidgets.kt");
  const live = kotlin("CalendarLive.kt");
  const display = live.slice(live.indexOf("fun widgetPresentation("), live.indexOf("fun widgetTarget("));
  expect(display).toContain("if (!WidgetProfiles.previewAllowed(context)) return@locked null");
  expect(display).toContain("CalendarStore.presentation(context)");
  expect(kotlin("CalendarStore.kt")).toContain("it.generation.id == visible");
  expect(calendar).toContain("if (showTarget) CalendarLive.widgetPresentation(context, proposed) else null");
  expect(calendar).toContain("val record = if (allowed) current?.snapshot else null");
  expect(mail).toContain("if (!showData || !WidgetProfiles.previewAllowed(context)) null else saved(context)");
  expect(mail).toContain("!WidgetProfiles.previewAllowed(context) || !CalendarLive.allows(pairing)");
  expect(mail).toContain("bound == it.pairing");
  expect(mail).toContain("active == null -> R.layout.ohmail_widget_mail_disconnected");
});

it("draws the admitted Android previews and keeps quiet medium rows free of timestamps", () => {
  const mail = kotlin("MailWidgets.kt");
  expect(mail).toContain('record?.getInt(if (bell) "waiting" else if (later) "later" else "unread")');
  expect(mail).toContain('val rows = record?.getJSONArray(if (later) "answers" else "rows")');
  expect(mail).toContain("large || showDetails");
  expect(mail).toContain('value.getJSONObject("freshness")');
  expect(mail).toContain("R.color.ohmail_widget_pill");
  const week = kotlin("CalendarWidgets.kt");
  expect(week).toContain("position(event.startMs)");
});

it("preserves an admitted account and its notices on a transient identity read", () => {
  const connection = read("src/net/connection.tsx");
  expect(connection).toContain('verdict.kind === "unverified" && !session.standalone');
});

it("keeps the installed publication on ordinary widget refreshes and hides native dialogs when the app locks", () => {
  const page = read("web/src/page.tsx");
  expect(page).not.toContain("calendarPublisher(widgets.send, widgets.clear), [widgets, revision]");
  const lock = read("src/ui/AppLock.tsx");
  expect(lock).toContain("{!locked && children}");
});

it("checks the current shared copy when a scheduled iOS entry renders and never shows a mail write time as a check", () => {
  for (const [name, appearance] of [["OhcalWidget.swift", "entry.presentation("], ["OhmailWidget.swift", "entry.presentation("]]) {
    expect(read("modules/ohmail-calendar/ios-widget/" + name)).toContain(appearance);
  }
  expect(kotlin("MailWidgets.kt")).not.toContain("R.string.ohmail_widget_offline_since");
  expect(read("modules/ohmail-calendar/ios-widget/OhmailWidget.swift")).not.toContain("Offline since");
});

it("restores a protected calendar preview without rearming reminders", () => {
  const subscriber = swift("CalendarNoticeSubscriber.swift");
  expect(subscriber).toContain("UIApplication.protectedDataDidBecomeAvailableNotification");
  expect(subscriber).toContain("CalendarStore.restoreWidgetProjection()");
  expect(subscriber).not.toContain("CalendarAlerts.arm(");
});

it("resets the Doorbell theme on populated redraws and formats Android event clocks by locale", () => {
  const mail = kotlin("MailWidgets.kt");
  expect(mail).toContain("else R.drawable.ohmail_widget_hot_dot");
  expect(kotlin("CalendarWidgets.kt")).toContain('getBestDateTimePattern(locale, "jm")');
});

it("uses one size budget on both sides of the calendar projection", () => {
  const store = read(ios + "CalendarStore.swift");
  expect(store).toContain("limit: CalendarWidgetData.byteLimit");
  expect(store).toContain("encodeForWidget()");
});

it("checks consent in the iOS native mail writer before writing detail fields", () => {
  const module = read(ios + "OhmailCalendarModule.swift");
  const keep = module.slice(module.indexOf('AsyncFunction("keepMail")'), module.indexOf('Function("mailTarget")'));
  expect(keep).toContain('widgetMailConsent(instance)');
  expect(keep).toContain('allowDetails:');
  expect(keep).toContain('self.mailPublication == publication');
});

it("keeps only the shared iOS widget projections readable after the first device unlock", () => {
  const subscriber = swift("CalendarNoticeSubscriber.swift");
  const mail = swift("MailWidgetStore.swift");
  const calendar = swift("CalendarStore.swift");
  expect(subscriber).not.toContain("protectedDataWillBecomeUnavailableNotification");
  expect(mail).toMatch(/encode\(publicCopy\)\.write\(to: shared, options: \[\.atomic, \.completeFileProtectionUntilFirstUserAuthentication\]/);
  expect(mail).toMatch(/encode\(privateCopy\)\.write\(to: local, options: \[\.atomic, \.completeFileProtection\]/);
  expect(calendar).toMatch(/write\(to: directory\.appendingPathComponent\(widgetFile\), options: \[\.atomic, \.completeFileProtectionUntilFirstUserAuthentication\]/);
  expect(read("plugins/calendar-native.js")).toContain("<string>NSFileProtectionCompleteUntilFirstUserAuthentication</string>");
});

it("draws mail pills and calendar marks with the launcher's locale and night palette", () => {
  for (const name of ["CalendarWidgets.kt", "MailWidgets.kt"]) {
    expect(kotlin(name)).toContain("val words = widgetContext(context)");
  }
  const calendar = kotlin("CalendarWidgets.kt");
  expect(calendar).toContain("setLocales(system.locales)");
  expect(calendar).toContain("uiMode = system.uiMode and Configuration.UI_MODE_NIGHT_MASK");
});

it("marks each reply owed separately and permits the round one-cell Next face", () => {
  expect(kotlin("MailWidgets.kt")).toContain("owed = later");
  const later = read("modules/ohmail-calendar/android/src/main/res/xml/ohmail_widget_answer_later_info.xml");
  expect(later).toContain('android:minResizeHeight="58dp"');
  const next = read("modules/ohmail-calendar/android/src/main/res/xml/ohcal_widget_next_info.xml");
  expect(next).toContain('android:minResizeWidth="40dp"');
  expect(kotlin("CalendarWidgets.kt")).toContain("R.layout.ohcal_widget_next_compact");
  const mail = read("modules/ohmail-calendar/ios-widget/OhmailWidget.swift");
  expect(mail).toContain("if family == .systemSmall { return isOpen ? 56 : 72 }");
  expect(mail).toContain("if face == .later { owedMark }");
});

it("renders the Android display face before it crosses RemoteViews", () => {
  const template = read("modules/ohmail-calendar/android/src/main/res/layout/ohmail_widget_mail_face.xml");
  expect(template).toMatch(/<ImageView android:id="@\+id\/mail_widget_count"/);
  expect(kotlin("MailWidgets.kt")).toContain("drawWidgetText(R.id.mail_widget_count");
  expect(kotlin("CalendarWidgets.kt")).toContain("drawWidgetText(R.id.ohcal_n_date");
});

it("keeps the iOS account and exact destination in the routed link", () => {
  const selector = "a".repeat(64);
  expect(mailWidgetSelection(selector, "r:letter-one")).toBe(true);
  expect(mailWidgetSelection(selector, "a:letter-two")).toBe(true);
  expect(mailWidgetSelection(selector, "later")).toBe(true);
  expect(mailWidgetSelection(selector, "r0")).toBe(false);
  expect(mailWidgetSelection(selector, "r:letter?extra")).toBe(false);
  expect(calendarWidgetSelection(selector + "/e/instance/1000")).toBe(true);
  expect(calendarWidgetSelection(selector + "/j/instance/1000")).toBe(true);
  expect(calendarWidgetSelection(selector + "/m2026-11-01")).toBe(true);
  expect(calendarWidgetSelection(selector + "/e/instance/1000/other")).toBe(false);
  expect(calendarWidgetSelection(selector + "/j/instance/9999999999999999")).toBe(false);
});

it("paints the widget captions in the studio's Hanken weights", () => {
  const root = "modules/ohmail-calendar/android/src/main/res/layout/";
  expect(read(root + "ohmail_widget_mail_face.xml")).toMatch(/<ImageView android:id="@\+id\/mail_widget_heading"/);
  expect(read(root + "ohcal_widget_today.xml")).toMatch(/<ImageView android:id="@\+id\/ohcal_t_weekday"/);
  expect(kotlin("WidgetText.kt")).toContain("R.font.hanken_700");
  expect(kotlin("CalendarWidgets.kt")).toContain("R.font.hanken_600");
});

it("draws the mail dot from the numeral baseline", () => {
  expect(kotlin("MailWidgets.kt")).toContain("dotView = R.id.mail_widget_dot");
  expect(kotlin("WidgetText.kt")).toContain("0.264f");
  expect(kotlin("WidgetText.kt")).toContain("0.046f");
});

it("uses the full date size on the two-row Today widget", () => {
  expect(kotlin("CalendarWidgets.kt")).toMatch(/drawWidgetText\(R.id.ohcal_t_date[^\n]+if \(height < 145\) 44f else 56f/);
});

it("bounds every Android placement to its designed resize range", () => {
  const providers = [
    ["ohcal_widget_next", [40, 40, 125, 200]],
    ["ohcal_widget_today", [260, 55, 330, 200]],
    ["ohcal_widget_week", [260, 160, 330, 200]],
    ["ohcal_widget_month", [185, 160, 270, 315]],
    ["ohmail_widget_ohbox", [110, 58, 330, 315]],
    ["ohmail_widget_answer_later", [110, 58, 270, 200]],
    ["ohmail_widget_doorbell", [48, 48, 125, 200]],
  ] as const;
  for (const [name, values] of providers) {
    const sheet = read(`modules/ohmail-calendar/android/src/main/res/xml/${name}_info.xml`);
    const dims = ["minResizeWidth", "minResizeHeight", "maxResizeWidth", "maxResizeHeight"];
    expect(dims.map((dimension) => Number(sheet.match(new RegExp(`android:${dimension}="(\\d+)dp"`))?.[1])), name)
      .toEqual(values);
  }
});

it("keeps the Week summary drawable and uses the large Ohbox face when a tall widget fits it", () => {
  const calendar = read("modules/ohmail-calendar/android/src/main/java/app/ohmail/calendar/CalendarWidgets.kt");
  const week = read("modules/ohmail-calendar/android/src/main/res/layout/ohcal_widget_week.xml");
  expect.soft(calendar).not.toContain('"setOrientation"');
  expect.soft(week).toMatch(/ohcal_w_inline_summary[^>]*android:orientation="horizontal"/);
  const mail = read("modules/ohmail-calendar/android/src/main/java/app/ohmail/calendar/MailWidgets.kt");
  expect.soft(mail).toContain("val large = !later && width > 200 && height >= 270");
});

it("gives iPhone Today at most one Join below the selected visible row", () => {
  const calendar = read("modules/ohmail-calendar/ios-widget/OhcalWidget.swift");
  expect(calendar).toContain("firstJoin");
  expect(calendar).toContain("join: index == join?.index ? join?.url : nil");
  expect(calendar).not.toContain("if let join = joinLink(event)");
});

it("draws the iPhone preview lines in the shipped text roles", () => {
  const mail = read("modules/ohmail-calendar/ios-widget/OhmailWidget.swift");
  const calendar = read("modules/ohmail-calendar/ios-widget/OhcalWidget.swift");
  expect(mail).toContain("WidgetType.bold(family == .systemLarge ? 16 : 13)");
  expect(mail).toContain("Text(details.subject).font(WidgetType.semibold())");
  expect(calendar).toContain("Text(title).font(WidgetType.semibold())");
  expect(read("plugins/calendar-native.js")).toContain('"hanken-400.ttf"');
});

it("binds one Join independently in every Android layout", () => {
  const calendar = kotlin("CalendarWidgets.kt");
  expect(calendar).toMatch(/widgetViews\(options\) \{ width, height ->\s+val tap = Taps\(context, generation, record, now\)/);
});

it("keeps the empty-day line above tomorrow's linked event on Today", () => {
  const layout = read("modules/ohmail-calendar/android/src/main/res/layout/ohcal_widget_today.xml");
  expect.soft(layout.indexOf('android:id="@+id/ohcal_t_nothing"')).toBeLessThan(layout.indexOf('android:id="@+id/ohcal_t_r1"'));
  expect.soft(kotlin("CalendarWidgets.kt")).toContain("model.afterToday.takeIf { index == 0 }");
  const calendar = read("modules/ohmail-calendar/ios-widget/OhcalWidget.swift");
  expect.soft(calendar).toMatch(/else if events\.isEmpty && entry\.data != nil && redaction\.isEmpty \{\s*nothing\s*if let event = entry\.next \{ eventLink\(event, join: nil\) \}/);
  expect.soft(calendar).not.toContain("Double($0.ends ?? $0.begins) >= now");
});

it("anchors the large Ohbox rows above the footer and preserves their roles", () => {
  const mailAndroid = kotlin("MailWidgets.kt");
  expect.soft(mailAndroid).toContain("if (large || !wide && !short) View.VISIBLE");
  expect.soft(mailAndroid).toContain("setViewVisibility(rowTimeSpacers[index], if (large)");
  const mail = read("modules/ohmail-calendar/ios-widget/OhmailWidget.swift");
  expect.soft(mail).toMatch(/if family == \.systemLarge \{\s*Spacer\(minLength: 10\)\s*VStack[^\n]+\{ rows \}\s*footer/);
  expect.soft(mail).toContain("senderCircle(details.sender, unread:");
  expect.soft(mail).toMatch(/Text\(label\)\.font\(WidgetType\.semibold\(\)\)\.foregroundStyle\(\.secondary\)/);
  expect.soft(mail).toMatch(/Text\(count\.formatted\(\)\)\.font\(WidgetType\.bold\(\)\)/);
});

it("keeps the installed calendar outbox act list on both phones", () => {
  const expected = [
    "calendar_event_create",
    "calendar_event_update",
    "calendar_event_delete",
    "calendar_event_move",
    "calendar_event_answer",
    "calendar_write_retry",
    "calendar_write_dismiss",
  ];
  for (const file of ["ios/Keeper.swift", "android/src/main/java/app/ohmail/shell/Keeper.kt"]) {
    const source = readFileSync(
      new URL("../modules/ohmail-shell/" + file, import.meta.url),
      "utf8",
    );
    const acts = source.slice(source.indexOf('"calendar_event_create"')).split(/[\])]/)[0]!;
    expect(acts.match(/calendar_\w+/g)).toEqual(expected);
  }
});

describe("a calendar reminder tap", () => {
  it("uses the calendar link queue at launch and while open", () => {
    const selection = "a".repeat(64) + "/r/" + "b".repeat(64) + "/1700000000000";
    const received: string[] = [];
    expect(captureInitialWidgetLink("ohcal://calendar-widget/" + selection)).toBe(true);
    const stop = watchWidgetLinks((value) => { received.push(value); });
    try {
      expect(received).toEqual([selection]);
      for (const scheme of ["ohcal", "ohcal-preview"]) {
        const path = scheme + "://calendar-widget/" + selection;
        expect(widgetGeneration(path, scheme)).toBe(selection);
        expect(redirectSystemPath({ path, initial: false })).toBe("");
      }
      expect(received.slice(-2)).toEqual([selection, selection]);
      expect(calendarWidgetSelection(selection + "/extra")).toBe(false);
      expect(calendarWidgetSelection(selection.replace("b".repeat(64), "title"))).toBe(false);
    } finally {
      stop();
    }
  });

  it("puts the occurrence in Android's explicit widget intent", () => {
    expect(kotlin("CalendarAlertPoster.kt")).toContain("CalendarWidgets.reminder(context, pairing, alert)");
    const widgets = kotlin("CalendarWidgets.kt");
    expect(widgets).toContain('appendPath("r")');
    expect(widgets).toContain("alert.startMs");
    expect(widgets).toContain("alert.eventId");
  });

  it("hands only a default tap on our iPhone reminder to the app's URL delegate", () => {
    expect(swift("CalendarAlerts.swift")).toContain('"reminder":');
    const delegate = swift("CalendarNoticeSubscriber.swift");
    expect(delegate).toContain("UNNotificationDefaultActionIdentifier");
    expect(delegate).toContain("request.identifier.hasPrefix(CalendarAlerts.head)");
    expect(delegate).toContain("app.delegate?.application?(app, open:");
  });

  it("checks the pairing, start and visibility in live days and alerts on both phones", () => {
    const android = kotlin("OhmailCalendarModule.kt");
    const iphone = swift("OhmailCalendarModule.swift");
    expect(android).toContain("!CalendarLive.allows(pairing) || !WidgetProfiles.previewAllowed(context)");
    expect(iphone).toContain("guard self.admitted == pairing, !WidgetAccounts.appLockEnabled() else { return nil }");
    for (const code of [android, iphone]) {
      const reminder = code.slice(code.search(/func? reminderTarget/));
      expect(reminder).toContain("generation.pairing");
      expect(reminder).toContain("snapshot.days");
      expect(reminder).toContain("snapshot.alerts");
      expect(reminder).toContain("startMs == start");
      expect(reminder.replaceAll("?", "")).toContain('label.word == "busy"');
      expect(reminder).toContain("widgetAccountTag(pairing)");
    }
  });
});
