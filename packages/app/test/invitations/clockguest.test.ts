import { describe, it, expect } from "vitest";
import { invitationsOf, type InvitationsInput } from "@ohmail/app-logic/calendar/invitations";
import { readerZones } from "@ohmail/app-logic/calendar";
import { whenOf } from "../../src/invitations/words.js";

const textStub = (key: string, vars?: Record<string, string>) =>
  key === "span" && vars ? `${vars.from}–${vars.to}` : key;

const todayKey = "2026-10-25";

/** One invitation on the night the Zurich clocks go back, labelled as the list shows it. */
function whenLabel(startIso: string, endIso: string, locale: string): string {
  const input = {
    occurrences: [
      {
        key: null,
        day: todayKey,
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
    todayKey,
    zone: "Europe/Zurich",
    zones: readerZones(),
  } as unknown as InvitationsInput;
  const row = invitationsOf(input).toAnswer[0];
  expect(row).toBeDefined();
  return whenOf(row!.when, todayKey, todayKey, locale, textStub);
}

describe("a folded span", () => {
  it("keeps both clocks and names the length, in en and de", () => {
    const en = whenLabel("2026-10-25T00:30:00Z", "2026-10-25T01:15:00Z", "en");
    expect(en.endsWith("02:30–02:15 (45 minutes)")).toBe(true);
    const de = whenLabel("2026-10-25T00:30:00Z", "2026-10-25T01:15:00Z", "de");
    expect(de.endsWith("02:30–02:15 (45 Minuten)")).toBe(true);
  });

  it("shows both clocks and the length when the end reads the start's hour", () => {
    const en = whenLabel("2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z", "en");
    expect(en.endsWith("02:30–02:30 (1 hour)")).toBe(true);
    const de = whenLabel("2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z", "de");
    expect(de.endsWith("02:30–02:30 (1 Stunde)")).toBe(true);
  });

  it("leaves a meeting before the fold without a length", () => {
    const en = whenLabel("2026-10-25T00:30:00Z", "2026-10-25T00:45:00Z", "en");
    expect(en.endsWith("02:30–02:45")).toBe(true);
    expect(en).not.toContain("(");
  });
});
