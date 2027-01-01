import "../packages/app/test/display-controls.js";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { preferenceMembers, type PreferenceMember } from "@trafficflow/core/ui-preferences";

const app = "packages/app/src/";
const logic = "packages/app-logic/src/";
const general = app + "settings/browser/GeneralSettings.tsx";
const calendar = app + "calsettings/CalendarDisplay.tsx";
const channels = app + "settings/browser/use-notification-settings.ts";
const alerts = app + "settings/browser/MailSettings.tsx";
const notices = app + "mail-state/account-display.ts";
const switches = app + "mail-state/account-switch.tsx";
const branches = app + "folder/use-folder-branches.ts";
const pile = logic + "lists/pile-note.ts";
const writers: Record<PreferenceMember, string> = {
  tagsEnabled: switches,
  trashInSidebar: switches,
  tagsOpen: notices,
  foldersOpen: notices,
  foldersShowAll: branches,
  folderBranches: branches,
  folderPins: app + "folder/RailSeat.tsx",
  threadOrder: app + "reader/thread-order.ts",
  subjectHeading: general,
  mailboxChip: general,
  imageQuality: general,
  afterVerb: general,
  layout: app + "mail/ground/MailKeys.tsx",
  palette: app + "settings/browser/face-settings.ts",
  searchSort: logic + "search/order.ts",
  newsNote: pile,
  receiptsNote: pile,
  seedReview: logic + "mailboxes/first-run/seed-offer.ts",
  organizingNotice: app + "ohbox/OhboxHead.tsx",
  junkSweep: logic + "screener/junk-window.ts",
  opensIn: calendar,
  weekStart: calendar,
  weekends: calendar,
  zone: calendar,
  showDeclined: calendar,
  mailOffers: calendar,
  mailEvidenceOff: calendar,
  calendarMailboxesOff: calendar,
  dayAgendaClosed: app + "calendar/use-agenda-panel.ts",
  ohbox: channels,
  screener: channels,
  pairing: channels,
  scheduled: channels,
  cal_alert: alerts,
  cal_summary: alerts,
  cal_invitation: alerts,
  cal_answer: alerts,
  cal_change: alerts,
  cal_found: alerts,
  summaryMinute: alerts,
};
function shared(member: PreferenceMember, source: string) {
  const file = writers[member];
  const compact = source.replace(/\s+/g, "");
  if (file === general) {
    const call = {
      subjectHeading: "shareSubject",
      mailboxChip: "shareMailboxChip",
      imageQuality: "shareQuality",
      afterVerb: "shareAfterVerb",
    }[member as "subjectHeading"];
    return compact.includes('useDisplayChoice("' + member + '"') && compact.includes(call + "(");
  }
  if (member === "palette")
    return compact.includes("preferences?.change(") && compact.includes('member:"palette"');
  if (file === calendar)
    return (
      compact.includes("view.change({member,") &&
      readFileSync(app + "calsettings/device.ts", "utf8").includes(member + ":")
    );
  if (file === channels && !compact.includes("shareChannels(preferencesRow,current,next)")) return false;
  if (file === alerts)
    return compact.includes('preferences?.change({member:key==="summaryAt"?"summaryMinute":key');
  if (file === pile) return compact.includes("useDisplayChoice(") && compact.includes("save(Number(");
  if (member === "searchSort") return compact.includes('useDisplayChoice("searchSort",local,store)');
  if (member === "junkSweep") return compact.includes("shareSweep(dismissKeyOf(");
  return (
    compact.includes('"' + member + '"') &&
    /change\(\{member[, :]/.test(compact) &&
    compact.includes('mode:"edit"')
  );
}
it("keeps an account writer at each control", () => {
  for (const member of preferenceMembers)
    expect(shared(member, readFileSync(writers[member], "utf8")), member).toBe(true);
});

// Count each inline write so a new control in an already classified file needs a decision too.
const classified: Record<string, number> = {
  // device
  "apps/desktop/src/DesktopDefaultMail.tsx": 1,
  "apps/desktop/src/invitation-receipts.ts": 1,
  "apps/desktop/src/local-diagnostics.ts": 1,
  "apps/desktop/src/local-first-run.ts": 1,
  "apps/desktop/src/main.tsx": 1,
  "apps/desktop/src/omarchy-paint.ts": 1,
  "apps/desktop/src/window-sweep.ts": 2,
  "apps/webapp/app/(product)/approve/approval-return.ts": 1,
  "apps/webapp/app/(product)/resume/signed-out-note.ts": 1,
  "apps/webapp/app/bootstrap-answer.ts": 1,
  "apps/webapp/app/bootstrap-script.ts": 1,
  "apps/webapp/app/pending-sign-out-storage.ts": 5,
  "apps/webapp/app/plan-hint.ts": 1,
  "apps/webapp/app/revoked-door.ts": 1,
  "apps/webapp/app/session-refresh.ts": 4,
  "apps/webapp/app/shell/notification-settings.ts": 4,
  "apps/webapp/app/sign-out.ts": 4,
  "apps/webapp/app/signed-out-signal.ts": 1,
  [app + "frame/route-memory.ts"]: 3,
  [app + "host/browser/list-history.ts"]: 2,
  [logic + "doors/app-update.ts"]: 1,
  [logic + "doors/setup-resume.ts"]: 2,
  [logic + "doors/wall-lift.ts"]: 1,
  [logic + "lists/column-store.ts"]: 1,
  [logic + "notices/told-devices.ts"]: 1,
  [logic + "ohbox/picks.ts"]: 1,
  [logic + "reading/reading-along.ts"]: 1,
  [logic + "screener/impersonation-filed.ts"]: 1,
  [logic + "session/start-switches.ts"]: 1,
  [logic + "text/text-size.ts"]: 2,
  // recovery
  "apps/desktop/src/window-outbox-store.ts": 1,
  "apps/mobile/web/src/bench.ts": 2,
  // PageCopy.setItem writes to the in-memory recovery copy when WebKit denies storage.
  "apps/mobile/web/src/boot.ts": 1,
  "apps/mobile/web/src/kept-storage.ts": 2,
  "apps/mobile/web/src/old-copy.ts": 2,
  "apps/webapp/app/erased-door.ts": 1,
  [app + "calendar/kept-event-edit.ts"]: 1,
  [app + "calendar/new-event-draft.ts"]: 3,
  [logic + "press/delete-intents.ts"]: 1,
  [logic + "press/routing-undo.ts"]: 1,
  [logic + "screener/kept-rescues.ts"]: 4,
  [logic + "screener/press-journal.ts"]: 1,
  [logic + "screener/screener-presses.ts"]: 4,
  [logic + "session/boot-cache.ts"]: 1,
  [logic + "storage/persisted-ui.ts"]: 6,
  [logic + "writing/compose-autosave.ts"]: 1,
  [logic + "writing/compose.ts"]: 9,
  [logic + "writing/mail-send.ts"]: 4,
  [logic + "writing/queued-send-notices.ts"]: 1,
  [logic + "writing/reply-autosave.ts"]: 3,
  [logic + "writing/send-lock.ts"]: 1,
  [logic + "writing/undo-draft-copy.ts"]: 1,
  // mirrors
  "apps/mobile/web/src/calendar-device.ts": 1,
  "apps/mobile/web/src/notice-letter.ts": 1,
  "apps/mobile/web/src/page.tsx": 1,
  "apps/webapp/app/shell/face-mirror.ts": 1,
  "apps/webapp/app/shell/locale.ts": 1,
  [app + "frame/ConnectionHost.tsx"]: 1,
  [app + "ohbox/mailbox-chip.ts"]: 1,
  [app + "reader/subject-display.ts"]: 1,
  [logic + "consent/preferences.ts"]: 1,
  [logic + "notices/browser-channels.ts"]: 1,
  [logic + "press/after-verb.ts"]: 1,
  [logic + "write/image-quality.ts"]: 1,
  // account
  [app + "calendar/connection-notice.ts"]: 1,
  [app + "calendar/use-agenda-panel.ts"]: 1,
  [app + "folder/use-folder-branches.ts"]: 2,
  [app + "mail-state/account-display.ts"]: 1,
  [app + "ohbox/OhboxHead.tsx"]: 1,
  [app + "reader/thread-order.ts"]: 1,
  [app + "mail-state/account-switch.tsx"]: 1,
  [logic + "lists/pile-note.ts"]: 1,
  [logic + "mailboxes/first-run/seed-offer.ts"]: 1,
  [logic + "screener/junk-window.ts"]: 1,
  [logic + "search/order.ts"]: 1,
};
// A second call through a classified door or local mirror still needs its own account writer.
const mirrorCalls: Record<string, string[]> = {
  [general]: ["writeAfterVerb", "writeImageQualityLevel", "writeMailboxChip", "writeSubjectDisplay"],
  [channels]: ["writeChannels", "writeChannels"],
  [alerts]: ["writeCalendarNotice"],
  [app + "ohbox/mailbox-chip.ts"]: ["writeMailboxChip", "storage.set"],
  [app + "reader/subject-display.ts"]: ["writeSubjectDisplay", "storage.set"],
  [app + "reader/thread-order.ts"]: ["storage.set"],
  [logic + "consent/preferences.ts"]: ["storage.set", "storage.set"],
  [logic + "mailboxes/first-run/seed-offer.ts"]: ["kept.set", "kept.set"],
  [logic + "notices/browser-channels.ts"]: [
    "writeChannels",
    "writeChannels",
    "writeCalendarNotice",
    "preferences.set",
    "preferences.set",
    "preferences.set",
    "preferences.set",
  ],
  [logic + "press/after-verb.ts"]: ["writeAfterVerb"],
  [logic + "write/image-quality.ts"]: ["writeImageQualityLevel"],
  [logic + "writing/writing-of.ts"]: ["writeImageQualityLevel"],
  "apps/mobile/web/src/settings-panes.tsx": [
    "writeChannels",
    "writeChannels",
    "writeCalendarNotice",
    "writeCalendarNotice",
  ],
  "apps/mobile/web/src/calendar-device.ts": ["storage.set"],
};
function mirrorWrites(source: string) {
  const names = Array.from(
    source.matchAll(
      /\b(\w+)\s*=\s*localStorageDoor\("(?:ui\.|reader\.|notifications\.channels|preferences|calendar\.display)/g,
    ),
    (m) => m[1],
  );
  return Array.from(
    source.matchAll(
      /\b(write(?:ImageQualityLevel|AfterVerb|Channels|CalendarNotice|MailboxChip|SubjectDisplay)|\w+\.set)\s*(?:<[^>]+>)?\s*\(/g,
    ),
    (m) => m[1]!,
  )
    .filter((call) => !call.endsWith(".set") || names.includes(call.split(".")[0]))
    .sort();
}
function unclassified(file: string, source: string) {
  const calls =
    source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .match(
        /\b(?:setItem|durableSet|usePersistedChoice|usePersistedFlag|usePersistedIdSet|localStorageDoor)\s*(?:<[^>]+>)?\s*\(/g,
      ) ?? [];
  return (
    JSON.stringify(mirrorWrites(source)) !== JSON.stringify([...(mirrorCalls[file] ?? [])].sort()) ||
    calls.length !== (classified[file] ?? 0)
  );
}
it("classifies inline persistence across the shared views and shells", () => {
  const missing: string[] = [];
  for (const root of [app, logic, "apps/webapp/app", "apps/desktop/src", "apps/mobile/web/src"]) {
    for (const path of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(path) || path.includes(".test.")) continue;
      const file = join(root, path);
      if (unclassified(file, readFileSync(file, "utf8"))) missing.push(file);
    }
  }
  expect(missing).toEqual([]);
});
