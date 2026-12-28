import { describe, it, expect } from "vitest";
import { invitationsOf, type InvitationsInput } from "@ohmail/app-logic/calendar/invitations";
import { readerZones } from "@ohmail/app-logic/calendar";
import { whenOf } from "../../src/invitations/words.js";

const textStub = (key: string, vars?: Record<string, string>) =>
  key === "span" && vars ? `${vars.from}–${vars.to}` : key;

/** One invitation on a day the Zurich clocks shift, labelled as the list shows it. */
function whenLabel(day: string, startIso: string, endIso: string, locale: string): string {
  const input = {
    occurrences: [
      {
        key: null,
        day,
        calendar: { id: "c", connectionId: "k", access: "owner" },
        writes: { waiting: null, refusal: null, refusedWriteId: null },
        record: {
          id: "a",
          title: "Visit",
          myAnswer: "none",
          organizer: { address: "a@example.org" },
          status: "confirmed",
        },
        occurrence: {
          start: { kind: "instant", epochMs: Date.parse(startIso) },
          end: { kind: "instant", epochMs: Date.parse(endIso) },
        },
      },
    ],
    connections: new Map(),
    ownAddresses: [],
    todayKey: day,
    zone: "Europe/Zurich",
    zones: readerZones(),
  } as unknown as InvitationsInput;
  const row = invitationsOf(input).toAnswer[0];
  expect(row).toBeDefined();
  return whenOf(row!.when, day, day, locale, textStub);
}

describe("an invitation across a clock change", () => {
  it("names the length a skipped morning held", () => {
    const en = whenLabel("2026-03-29", "2026-03-29T00:30:00Z", "2026-03-29T01:30:00Z", "en");
    expect(en.endsWith("01:30–03:30 (1 hour)")).toBe(true);
  });

  it("names the length a folded morning held though the clocks read later", () => {
    const en = whenLabel("2026-10-25", "2026-10-25T00:15:00Z", "2026-10-25T01:45:00Z", "en");
    expect(en.endsWith("02:15–02:45 (1 hour, 30 minutes)")).toBe(true);
  });

  it("leaves a meeting before the fold without a length", () => {
    const en = whenLabel("2026-10-25", "2026-10-25T00:30:00Z", "2026-10-25T00:45:00Z", "en");
    expect(en.endsWith("02:30–02:45")).toBe(true);
    expect(en).not.toContain("(");
  });
});
