/**
 * Changing only the repeat of a series that Google holds must not drop the days the other program
 * stored beside the rule (cancelled and added days as EXDATE and RDATE lines). Google's PATCH
 * replaces the whole recurrence array, so the writer keeps the held lines it does not own.
 */
import { formatRRule, parseRRule } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import type { WriteAnswer, WriteTarget } from "../src/port.js";

import { connection, google } from "./support/google-events-fake.js";

const KEY = "0123456789abcdef0123456789abcdef";
const calendar = { id: "cal-1" };
const never = new AbortController().signal;
const organizer = "kiln" + "@example.invalid";
const guest = "visitor" + "@example.invalid";
const oldRule = "RRULE:FREQ=WEEKLY;BYDAY=TU,TH";
const newRule = parseRRule("FREQ=WEEKLY;BYDAY=MO,WE")!;
const newRuleLine = `RRULE:${formatRRule(newRule)}`;
const word = (a: WriteAnswer): string => (a.ok ? "ok" : a.reason);

const plantSeries = (g: ReturnType<typeof google>, recurrence: readonly string[]) =>
  g.plant("series", {
    organizer: { email: organizer },
    attendees: [{ email: guest }],
    recurrence,
  });

const whole = (master: { id: string; version: string }): WriteTarget => ({
  id: master.id,
  version: master.version,
  text: null,
  occurrence: null,
  audience: { organizer, guests: [guest] },
  recurringSeries: true,
  writeKey: { hex: KEY },
});

const mutations = (g: ReturnType<typeof google>) => g.sent.filter((s) => s.method !== "GET");

describe("a repeat change keeps the days stored beside the rule", () => {
  it("keeps a cancelled day when the repeat changes", async () => {
    const g = google();
    const held = "EXDATE;TZID=Europe/Zurich:20261119T100000";
    const master = plantSeries(g, [oldRule, held]);
    expect(
      word(
        await g.writer.change(
          connection,
          calendar,
          whole(master),
          { summary: "A new rhythm", rule: newRule },
          never,
        ),
      ),
    ).toBe("ok");
    expect(mutations(g)).toHaveLength(1);
    expect(mutations(g)[0]?.body?.recurrence).toEqual([newRuleLine, held]);
    expect(g.records.get(master.id)?.recurrence).toEqual([newRuleLine, held]);
  });

  it("keeps an added day, and both kinds in their stored order", async () => {
    const g = google();
    const added = "RDATE;TZID=Europe/Zurich:20261201T100000";
    const master = plantSeries(g, [oldRule, added]);
    expect(word(await g.writer.change(connection, calendar, whole(master), { rule: newRule }, never))).toBe(
      "ok",
    );
    expect(g.records.get(master.id)?.recurrence).toEqual([newRuleLine, added]);

    const cancelled = "EXDATE;TZID=Europe/Zurich:20261119T100000";
    const both = plantSeries(g, [oldRule, cancelled, added]);
    expect(word(await g.writer.change(connection, calendar, whole(both), { rule: newRule }, never))).toBe(
      "ok",
    );
    expect(g.records.get(both.id)?.recurrence).toEqual([newRuleLine, cancelled, added]);
  });

  it("empties the array when the repeat is removed, and leaves it alone when only the title changes", async () => {
    const g = google();
    const held = "EXDATE;TZID=Europe/Zurich:20261119T100000";
    const master = plantSeries(g, [oldRule, held]);
    expect(word(await g.writer.change(connection, calendar, whole(master), { rule: null }, never))).toBe(
      "ok",
    );
    expect(g.records.get(master.id)?.recurrence).toEqual([]);

    const titled = plantSeries(g, [oldRule, held]);
    expect(
      word(await g.writer.change(connection, calendar, whole(titled), { summary: "Only the title" }, never)),
    ).toBe("ok");
    expect(mutations(g).at(-1)?.body?.recurrence).toBeUndefined();
    expect(g.records.get(titled.id)?.recurrence).toEqual([oldRule, held]);
  });

  it("answers the same write key twice with one stored change", async () => {
    const g = google();
    const held = "EXDATE;TZID=Europe/Zurich:20261119T100000";
    const master = plantSeries(g, [oldRule, held]);
    const change = { summary: "A new rhythm", rule: newRule };
    expect(word(await g.writer.change(connection, calendar, whole(master), change, never))).toBe("ok");
    expect(word(await g.writer.change(connection, calendar, whole(master), change, never))).toBe("ok");
    expect(mutations(g)).toHaveLength(1);
    expect(g.records.get(master.id)?.recurrence).toEqual([newRuleLine, held]);
  });
});
