const fs = require("node:fs");
const path = require("node:path");
const {
  AndroidConfig, createRunOncePlugin, withAndroidManifest, withDangerousMod, withEntitlementsPlist, withInfoPlist, withMainActivity,
  withXcodeProject,
} = require("expo/config-plugins");
const { variantOfAppId } = require("../variant-config");

/** Each app embeds its own WidgetKit bundle and has its own group. Only ohcal declares exact alarms. */
const TARGET = "OhcalWidget";
const MODULE = path.join(__dirname, "../modules/ohmail-calendar");
/** The extension's own sources, and the three it compiles with the module. */
const WIDGET_SOURCES = ["OhcalWidget.swift", "OhmailWidget.swift"];
const SHARED_SOURCES = ["CalendarSnapshot.swift", "CalendarStore.swift", "CalendarWords.swift", "MailWidgetStore.swift", "WidgetAccounts.swift"];
const FONTS = ["bricolage-800.ttf", "hanken-400.ttf", "hanken-600.ttf", "hanken-700.ttf"];
const SETTINGS_CATALOG = "Localizable.xcstrings";
const WIDGET_RESOURCES = [...FONTS, SETTINGS_CATALOG];
const FONT_ROOT = path.join(__dirname, "../../../packages/tokens/fonts");
const GROUP_KEY = "com.apple.security.application-groups";

function rowOf(id) {
  const found = variantOfAppId(id);
  if (found === null) throw new Error(`calendar-native: the app's identifier "${id}" is in no row of variants.json`);
  return found.row;
}

const carriesWidget = (row) => row.app === "ohcal";
/** The shared group's name for the calendar store. */
const groupOf = (row) => `group.${row.id}`;
const widgetIdOf = (row) => `${row.id}.widget`;

/** The app's entitlements with its shared group, where it carries the widget. */
function calendarEntitlements(entitlements, row) {
  const groups = entitlements[GROUP_KEY] ?? [];
  if (!groups.includes(groupOf(row))) entitlements[GROUP_KEY] = [...groups, groupOf(row)];
  return entitlements;
}

/** The app's Info.plist with the group's name for the module's store, where it carries the widget. */
function calendarInfoPlist(plist, row) {
  plist.OhcalGroup = groupOf(row);
  return plist;
}

const xmlEscape = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The extension's own Info.plist and entitlements, as files: plist XML without its document type, which Xcode reads alike. */
function extensionFiles(row, name) {
  return {
    [`${TARGET}-Info.plist`]: `<?xml version="1.0" encoding="UTF-8"?>
<!-- GENERATED at prebuild by apps/mobile/plugins/calendar-native.js. Do not edit here. -->
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>$(DEVELOPMENT_LANGUAGE)</string>
  <key>CFBundleDisplayName</key><string>${xmlEscape(name)}</string>
  <key>CFBundleExecutable</key><string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>$(PRODUCT_NAME)</string>
  <key>CFBundlePackageType</key><string>XPC!</string>
  <key>CFBundleShortVersionString</key><string>$(MARKETING_VERSION)</string>
  <key>CFBundleVersion</key><string>$(CURRENT_PROJECT_VERSION)</string>
  <key>OhcalGroup</key><string>${xmlEscape(groupOf(row))}</string>
  <key>OhcalWidgetScheme</key><string>${xmlEscape(row.scheme)}</string>
  <key>UIAppFonts</key>
  <array>${FONTS.map((font) => `<string>${font}</string>`).join("")}</array>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionPointIdentifier</key><string>com.apple.widgetkit-extension</string>
  </dict>
</dict>
</plist>
`,
    [`${TARGET}.entitlements`]: `<?xml version="1.0" encoding="UTF-8"?>
<!-- GENERATED at prebuild by apps/mobile/plugins/calendar-native.js. Do not edit here. -->
<plist version="1.0">
<dict>
  <key>${GROUP_KEY}</key>
  <array><string>${xmlEscape(groupOf(row))}</string></array>
  <key>com.apple.developer.default-data-protection</key><string>NSFileProtectionCompleteUntilFirstUserAuthentication</string>
</dict>
</plist>
`,
  };
}

/** The build settings of the app's own target that the extension takes as they are. */
function appSetting(project, name) {
  const configs = project.pbxXCBuildConfigurationSection();
  for (const key of Object.keys(configs)) {
    const value = configs[key]?.buildSettings?.[name];
    if (value !== undefined && configs[key].buildSettings.PRODUCT_NAME !== `"${TARGET}"`) return value;
  }
  return undefined;
}

/**
 * The widget's extension as a target of `project`, once: its group and files, its sources, its settings, embedded in
 * the app (the `xcode` package's own app extension: the copy phase into the app's plug-ins and the dependency).
 */
function addWidgetTarget(project, row, { version, build }) {
  // The `xcode` package keeps a target's name quoted.
  if (project.pbxTargetByName(TARGET) || project.pbxTargetByName(`"${TARGET}"`)) return project;
  // The package adds the app's dependency on the extension only into sections that exist: a project of one target
  // has neither, so they are made first (empty), or the app would embed a product it does not build first.
  const objects = project.hash.project.objects;
  objects.PBXTargetDependency = objects.PBXTargetDependency ?? {};
  objects.PBXContainerItemProxy = objects.PBXContainerItemProxy ?? {};
  const target = project.addTarget(TARGET, "app_extension", TARGET, widgetIdOf(row));
  const sources = [...WIDGET_SOURCES, ...SHARED_SOURCES];
  const group = project.addPbxGroup([...sources, ...WIDGET_RESOURCES, `${TARGET}-Info.plist`, `${TARGET}.entitlements`], TARGET, TARGET);
  project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
  project.addBuildPhase(sources, "PBXSourcesBuildPhase", "Sources", target.uuid);
  project.addBuildPhase(WIDGET_RESOURCES, "PBXResourcesBuildPhase", "Resources", target.uuid);
  for (const file of Object.values(project.pbxFileReferenceSection())) {
    if (file.path === SETTINGS_CATALOG || file.path === `"${SETTINGS_CATALOG}"`) {
      file.lastKnownFileType = "text.json.xcstrings";
    }
  }
  project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);
  const list = project.pbxXCConfigurationList()[target.pbxNativeTarget.buildConfigurationList];
  const configs = project.pbxXCBuildConfigurationSection();
  for (const { value } of list.buildConfigurations) {
    Object.assign(configs[value].buildSettings, {
      SWIFT_VERSION: "5.0",
      SWIFT_ACTIVE_COMPILATION_CONDITIONS: row.app === "ohmail" ? "OHMAIL_WIDGETS" : "OHCAL_WIDGETS",
      IPHONEOS_DEPLOYMENT_TARGET: Math.max(parseFloat(appSetting(project, "IPHONEOS_DEPLOYMENT_TARGET")) || 0, 17).toFixed(1),
      TARGETED_DEVICE_FAMILY: '"1,2"',
      CODE_SIGN_ENTITLEMENTS: `"${TARGET}/${TARGET}.entitlements"`,
      CODE_SIGN_STYLE: "Automatic",
      MARKETING_VERSION: `"${version}"`,
      CURRENT_PROJECT_VERSION: `"${build}"`,
      APPLICATION_EXTENSION_API_ONLY: "YES",
      GENERATE_INFOPLIST_FILE: "NO",
      SKIP_INSTALL: "YES",
    });
  }
  return project;
}

/** Whether an app declares exact alarms: the calendar's app. */
const declaresExactAlarms = (row) => row.app === "ohcal";

/** The four widgets, by their receiver's class in the module and their description's name. */
const WIDGETS = [
  ["app.ohmail.calendar.CalendarWidgetNext", "next"],
  ["app.ohmail.calendar.CalendarWidgetMonth", "month"],
  ["app.ohmail.calendar.CalendarWidgetToday", "today"],
  ["app.ohmail.calendar.CalendarWidgetWeek", "week"],
];
const MAIL_WIDGETS = [
  ["app.ohmail.calendar.MailWidgetOhbox", "ohbox"],
  ["app.ohmail.calendar.MailWidgetDoorbell", "doorbell"],
  ["app.ohmail.calendar.MailWidgetAnswerLater", "answer_later"],
];
const WIDGET_LABELS = {
  next: "@string/ohcal_widget_next",
  ohbox: "@string/ohmail_widget_ohbox",
  doorbell: "@string/ohmail_widget_doorbell",
  answer_later: "@string/ohmail_widget_answer_later",
  month: "@string/ohcal_widget_month", today: "@string/ohcal_widget_today", week: "@string/ohcal_widget_week" };

const named = (list, name) => (list ?? []).some((e) => e?.$?.["android:name"] === name);

/** The manifest with the calendar's exact alarm and widgets, each written once, for the calendar's app alone. */
function calendarManifest(manifest, row) {
  const root = manifest.manifest;
  if (declaresExactAlarms(row)) {
    root["uses-permission"] = root["uses-permission"] ?? [];
    if (!named(root["uses-permission"], "android.permission.USE_EXACT_ALARM")) {
      root["uses-permission"].push({ $: { "android:name": "android.permission.USE_EXACT_ALARM" } });
    }
    if (!named(root["uses-permission"], "android.permission.SCHEDULE_EXACT_ALARM")) {
      root["uses-permission"].push({ $: { "android:name": "android.permission.SCHEDULE_EXACT_ALARM", "android:maxSdkVersion": "32" } });
    }
  }
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  app.receiver = app.receiver ?? [];
  for (const [name, kind] of carriesWidget(row) ? WIDGETS : MAIL_WIDGETS) {
    if (named(app.receiver, name)) continue;
    app.receiver.push({
      $: { "android:name": name, "android:exported": "true", ...(WIDGET_LABELS[kind] ? { "android:label": WIDGET_LABELS[kind] } : {}) },
      "intent-filter": [{ action: [{ $: { "android:name": "android.appwidget.action.APPWIDGET_UPDATE" } }] }],
      "meta-data": [{ $: { "android:name": "android.appwidget.provider", "android:resource": `@xml/${carriesWidget(row) ? "ohcal" : "ohmail"}_widget_${kind}_info` } }],
    });
  }
  return manifest;
}

/** The extension's files at prebuild: its own sources, the three it shares with the module, its plist and entitlements. */
function writeExtension(iosRoot, row, name) {
  const dir = path.join(iosRoot, TARGET);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of WIDGET_SOURCES) fs.copyFileSync(path.join(MODULE, "ios-widget", f), path.join(dir, f));
  for (const f of SHARED_SOURCES) fs.copyFileSync(path.join(MODULE, "ios", f), path.join(dir, f));
  for (const font of FONTS) fs.copyFileSync(path.join(FONT_ROOT, font), path.join(dir, font));
  fs.copyFileSync(path.join(MODULE, "ios-widget", SETTINGS_CATALOG), path.join(dir, SETTINGS_CATALOG));
  for (const [f, text] of Object.entries(extensionFiles(row, name))) fs.writeFileSync(path.join(dir, f), text, "utf8");
  return dir;
}

function keepActivityIntent(source) {
  const override = `  override fun onNewIntent(intent: android.content.Intent) {
    setIntent(intent)
    super.onNewIntent(intent)
  }
`;
  if (source.includes(override)) return source;
  const onCreate = /^  override fun onCreate\((\w+): Bundle\?\) \{\n/m;
  if (!onCreate.test(source) || source.includes("override fun onNewIntent(")) {
    throw new Error("calendar-native: could not retain the latest Android activity intent");
  }
  // A restored task can receive its widget tap before Expo is ready to dispatch a linking event.
  // One restored after Android ended the app brings its last link along: a widget or a reminder was tapped once.
  return source.replace(onCreate, `${override}\n$&    if ($1 != null && intent?.data?.host in setOf("calendar-widget", "mail-widget")) intent.data = null\n`);
}

function withCalendarNative(config) {
  config = withAndroidManifest(config, (c) => {
    c.modResults = calendarManifest(c.modResults, rowOf(c.android?.package));
    return c;
  });
  config = withMainActivity(config, (c) => {
    c.modResults.contents = keepActivityIntent(c.modResults.contents);
    return c;
  });
  config = withEntitlementsPlist(config, (c) => {
    c.modResults = calendarEntitlements(c.modResults, rowOf(c.ios?.bundleIdentifier));
    return c;
  });
  config = withInfoPlist(config, (c) => {
    c.modResults = calendarInfoPlist(c.modResults, rowOf(c.ios?.bundleIdentifier));
    return c;
  });
  config = withDangerousMod(config, ["ios", (c) => {
    const row = rowOf(c.ios?.bundleIdentifier);
    writeExtension(c.modRequest.platformProjectRoot, row, c.name);
    return c;
  }]);
  return withXcodeProject(config, (c) => {
    c.modResults = addWidgetTarget(c.modResults, rowOf(c.ios?.bundleIdentifier), {
      version: c.version ?? "1.0.0", build: c.ios?.buildNumber ?? "1",
    });
    return c;
  });
}

module.exports = createRunOncePlugin(withCalendarNative, withCalendarNative.name, "1.0.0");
module.exports.TARGET = TARGET;
module.exports.carriesWidget = carriesWidget;
module.exports.declaresExactAlarms = declaresExactAlarms;
module.exports.calendarManifest = calendarManifest;
module.exports.WIDGETS = WIDGETS;
module.exports.groupOf = groupOf;
module.exports.calendarEntitlements = calendarEntitlements;
module.exports.calendarInfoPlist = calendarInfoPlist;
module.exports.addWidgetTarget = addWidgetTarget;
module.exports.writeExtension = writeExtension;
module.exports.extensionFiles = extensionFiles;
module.exports.keepActivityIntent = keepActivityIntent;
