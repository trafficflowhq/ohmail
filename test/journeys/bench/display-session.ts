import { csrfToken } from "../../../apps/webapp/app/csrf.js";
import { preferenceSession } from "../../../packages/app-logic/src/consent/preferences.js";
import {
  preferenceMembers,
  type PreferenceMember,
  type PreferenceOperation,
  type PreferenceValue,
} from "@trafficflow/core/ui-preferences";

const read = async () => (await (await fetch("/api/consent")).json()).uiPreferences;
const session = preferenceSession("second-window", async (preference, id) => {
  const response = await fetch("/api/consent/settings", {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "ohmail",
      "X-CSRF-Token": csrfToken() ?? "",
      "Idempotency-Key": id,
    },
    body: JSON.stringify({ preference }),
  });
  if (!response.ok) throw Object.assign(new Error("Preference refused"), { status: response.status });
  return response.json();
});
let unmount = session.mount();
export async function prepare() {
  session.accept(await read());
}
export function change({ folder, mailbox, reset }: { folder: string; mailbox: string; reset: boolean }) {
  const values = {
    tagsEnabled: false,
    tagsOpen: true,
    foldersOpen: false,
    trashInSidebar: true,
    foldersShowAll: true,
    threadOrder: "top",
    folderPins: folder,
    folderBranches: folder,
    subjectHeading: "each",
    mailboxChip: true,
    afterVerb: "close",
    imageQuality: "high",
    searchSort: "sender",
    layout: "zero",
    palette: "nord",
    seedReview: "1",
    newsNote: 4,
    receiptsNote: 6,
    organizingNotice: [JSON.stringify(["never_agreed", true, [mailbox]])],
    junkSweep: mailbox + ":4",
    opensIn: "week",
    weekStart: 6,
    weekends: false,
    showDeclined: false,
    zone: "Europe/Zurich",
    mailOffers: false,
    mailEvidenceOff: ["data"],
    calendarMailboxesOff: [],
    dayAgendaClosed: true,
    ohbox: false,
    screener: false,
    scheduled: false,
    pairing: false,
    cal_alert: true,
    cal_change: false,
    cal_invitation: false,
    cal_answer: true,
    cal_found: true,
    cal_summary: true,
    summaryMinute: 617,
  } satisfies Record<PreferenceMember, PreferenceValue>;
  const expected: Record<string, unknown> = {};
  for (const member of preferenceMembers) {
    const value = values[member];
    const action: PreferenceOperation["action"] =
      member === "folderPins" ? "pin" : member === "folderBranches" ? "expand" : "set";
    const operation: PreferenceOperation = reset
      ? { member, mode: "edit", action: "reset" }
      : { member, mode: "edit", action, value };
    session.snapshot()!.change(operation);
    expected[member] = reset
      ? member === "subjectHeading"
        ? "head"
        : null
      : action === "set"
        ? value
        : [value];
  }
  return expected;
}
export function restart() {
  unmount();
  unmount = session.mount();
  return prepare();
}
