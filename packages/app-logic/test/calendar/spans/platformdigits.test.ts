import { describe, expect, it } from "vitest";
import { intlZones, wall, zoned, type EventTime } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const ZONE = "Europe/Zurich";
const at = (h: number): EventTime => zoned(wall(2026, 11, 20, h, 0), ZONE);
const ev = (id: string, title: string) => ({ id, start: at(10), end: at(10), text: [title] });
const find = (q: string, items: ReturnType<typeof ev>[]) =>
  searchEvents({
    query: q,
    items,
    keyOf: (x) => x.id,
    textOf: (x) => x.text,
    today: "2026-11-16",
    zone: ZONE,
    zones,
  });

describe("full-width letters and digits match plain ones", () => {
  const roomTitle = `Room B${12}`;
  const trainTitle = `ICE ${72}`;
  const otherRoomTitle = `Room B${13}`;
  it("a full-width room query finds the plain room title", () => {
    const items = [ev("rb", roomTitle)];
    const r = find("Room \uFF22\uFF11\uFF12", items);
    expect(r.hits.map((h) => h.key)).toEqual(["rb"]);
    expect(r.hits[0]!.item.text).toEqual([roomTitle]);
    expect(r.readAs).toBe("");
  });
  it("a full-width train query finds the plain train title", () => {
    const items = [ev("ic", trainTitle)];
    const r = find("\uFF29\uFF23\uFF25 \uFF17\uFF12", items);
    expect(r.hits.map((h) => h.key)).toEqual(["ic"]);
    expect(r.hits[0]!.item.text).toEqual([trainTitle]);
    expect(r.readAs).toBe("");
  });
  it("a plain room query against a different room code finds nothing", () => {
    const r = find(roomTitle, [ev("other", otherRoomTitle)]);
    expect(r.hits).toEqual([]);
  });
});
