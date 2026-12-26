import { checkEvents, checkProjection } from "./display-cases.js";
import { makeDeps } from "./helpers.js";
import { expect, it } from "vitest";
import {
  preferenceValue,
  type PreferenceOperation,
  isPreferenceOperation,
} from "@trafficflow/core/ui-preferences";

export const examples = {
  subjectHeading: "each",
  mailboxChip: true,
  trashInSidebar: true,
  afterVerb: "close",
  searchSort: "sender",
  imageQuality: "original",
  layout: "zero",
  opensIn: "week",
  weekStart: 6,
  weekends: false,
  showDeclined: false,
  zone: "Europe/Zurich",
  mailOffers: false,
  mailEvidenceOff: ["data"],
  calendarMailboxesOff: [],
  dayAgendaClosed: true,
  summaryMinute: 620,
};
it("accepts each display choice and rejects malformed values", () => {
  for (const [member, value] of Object.entries(examples)) {
    const edit = { member, value, action: "set", mode: "edit" };
    expect(isPreferenceOperation(edit), member).toBe(true);
    expect(isPreferenceOperation({ ...edit, value: {} }), member).toBe(false);
  }
});

it("shares calendar display only with a calendar session and keeps the typed heading", async () => {
  await checkProjection(await makeDeps());
});
it("announces local server settings in their write transactions", async () => {
  await checkEvents(await makeDeps());
});

it("applies independent dismissals to the latest set", () => {
  for (const member of ["organizingNotice", "calendarMailboxesOff", "mailEvidenceOff"] as const) {
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    const [one, two] =
      member === "organizingNotice"
        ? ids.map((id) => JSON.stringify(["stopped", false, [id]]))
        : member === "mailEvidenceOff"
          ? ["calendar", "data"]
          : ids;
    const add = { member, action: "add", mode: "edit", value: two! } as const satisfies PreferenceOperation;
    expect(isPreferenceOperation(add)).toBe(true);
    const value = preferenceValue({ value: [one!], stamp: 1 }, add);
    expect(value).toEqual([one, two]);
    const remove = { ...add, action: "remove", value: one! } as const satisfies PreferenceOperation;
    expect(isPreferenceOperation(remove)).toBe(true);
    expect(preferenceValue({ value, stamp: 2 }, remove)).toEqual([two]);
  }
});
