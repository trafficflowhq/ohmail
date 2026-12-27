import { describe, expect, it } from "vitest";
import { intlZones, instant, type Placed } from "@ohmail/cal-core";
import { agendaDays } from "../../../src/calendar/spans/agenda.js";
import { monthWeeks } from "../../../src/calendar/spans/month.js";

/* The clock in Zurich falls back on the last Sunday of October: the same hour shows twice, and the
   order the reader must see is the order the meetings happen in, not the hour as it reads. */
const ZONE = "Europe/Zurich";
const TODAY = "2026-10-25";

const meeting = (startMs: number, id: string): Placed & { readonly id: string } => ({
  id,
  start: instant(startMs),
  end: instant(startMs + 600_000),
});

const keyOf = (x: { id: string }) => x.id;

const zones = intlZones();

function agendaRows(items: Placed[]) {
  const out = agendaDays({ from: TODAY, days: 1, today: TODAY, zone: ZONE, zones, items, keyOf });
  return out.days[0]!.rows;
}

function monthPieces(items: Placed[]) {
  const out = monthWeeks({
    month: "2026-10",
    weekStart: 0,
    today: TODAY,
    picked: null,
    open: null,
    zone: ZONE,
    zones,
    weekNumbers: false,
    items,
    keyOf,
  });
  return out.weeks.flatMap((w) => w.pieces);
}

const shownMinutes = (rows: { startMinute: number | null }[]) => rows.map((r) => r.startMinute);

describe("the order the clock goes back", () => {
  it("shows both views in the order the meetings happen", () => {
    /* 00:45Z is the later-looking 02:45 on the first pass of the hour; 01:10Z is 02:10 on the
       second pass: the first meeting really happens first, so it must stand first. */
    const first = meeting(Date.UTC(2026, 9, 25, 0, 45), "first");
    const second = meeting(Date.UTC(2026, 9, 25, 1, 10), "second");
    expect(agendaRows([first, second]).map((r) => r.key)).toEqual(["first", "second"]);
    expect(shownMinutes(agendaRows([first, second]))).toEqual([165, 130]);
    expect(monthPieces([first, second]).map((p) => p.key)).toEqual(["first", "second"]);
    expect(shownMinutes(monthPieces([first, second]))).toEqual([165, 130]);
  });

  it("orders a repeated hour even when the input lists it out of step", () => {
    /* Both read 02:10 on the reader's clock, but 00:10Z happens before 01:10Z. */
    const a = meeting(Date.UTC(2026, 9, 25, 0, 10), "a");
    const b = meeting(Date.UTC(2026, 9, 25, 1, 10), "b");
    expect(agendaRows([b, a]).map((r) => r.key)).toEqual(["a", "b"]);
    expect(monthPieces([b, a]).map((p) => p.key)).toEqual(["a", "b"]);
  });

  it("keeps identical readings in input order", () => {
    /* Two meetings at the very same instant stay as they were given. */
    const at = Date.UTC(2026, 9, 25, 0, 10);
    expect(agendaRows([meeting(at, "b"), meeting(at, "a")]).map((r) => r.key)).toEqual(["b", "a"]);
    expect(monthPieces([meeting(at, "b"), meeting(at, "a")]).map((p) => p.key)).toEqual(["b", "a"]);
  });
});
