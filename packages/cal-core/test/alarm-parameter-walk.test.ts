/** A walk with a folded parameter of drawn characters and two reminders between the imports and exports. */
import { describe, expect, it } from "vitest";
import { parseComponents, writeComponent } from "../src/ical/component.js";
import { fold, formatContentLine, makeParam } from "../src/ical/lines.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

/** Fixed seeds, one case each. */
const SEEDS = Array.from({ length: 16 }, (_, i) => i + 1);

/** Every character a drawn value may hold, quotes and line breaks included as they are. */
const POOL = ["a", "ö", "界", ",", ";", ":", "^", '"', "\n"];

/** The two reminders: a short and a long time before the start. */
const BEFORE = [5, 30].map((minutes) => `-PT${minutes}M`);

/** The next drawn value from the state a seed starts. */
function drawOne(x: number): [number, string] {
  const next = (Math.imul(x, 1664525) + 1013904223) >>> 0;
  return [next, POOL[(next >>> 8) % POOL.length]!];
}

/** Ninety drawn values, the first prefixed, as one parameter value. */
function drawnValue(seed: number): string {
  let x = seed >>> 0;
  let out = "";
  for (let n = 0; n < 90; n++) {
    const [next, piece] = drawOne(x);
    x = next;
    out += piece;
  }
  return `Hall,${out}`;
}

/** The calendar a seed writes: two reminders with the folded property between them. */
function calendarOf(seed: number): string {
  const param = makeParam("X-ROOM", [drawnValue(seed), "East"]);
  const seat = fold(formatContentLine({ name: "X-SEAT", params: [param], value: "west" }));
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:clay",
    `DTSTART:20261225${"T"}100000Z`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:Clay",
    `TRIGGER:${BEFORE[0]}`,
    "END:VALARM",
    seat,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:Clay",
    `TRIGGER:${BEFORE[1]}`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** The one root and its one event, or a failure naming the refusal. */
function readOrFail(text: string) {
  const parsed = parseComponents(text, DEFAULT_LIMITS);
  if (!parsed.ok) throw new Error(`the text was refused: ${parsed.reason}`);
  expect(parsed.dropped).toEqual([]);
  expect(parsed.components).toHaveLength(1);
  const root = parsed.components[0]!;
  expect(root.components).toHaveLength(1);
  const event = root.components[0]!;
  expect(event.components).toHaveLength(2);
  expect(event.components.map((c) => c.name)).toEqual(["VALARM", "VALARM"]);
  const triggers = event.components.map((c) => c.properties.find((p) => p.name === "TRIGGER")!.value);
  expect(triggers).toEqual(BEFORE);
  const seat = event.properties.find((p) => p.name === "X-SEAT")!;
  expect(seat.afterComponents).toBe(1);
  expect(seat.params).toHaveLength(1);
  expect(seat.params[0]!.values).toHaveLength(2);
  return { root, event, seat };
}

/** Every physical line of a written text at most 75 octets, with the CRLF-space fold between them. */
function checkPhysical(text: string): void {
  const physical = text.split("\r\n");
  expect(text.endsWith("\r\n")).toBe(true);
  for (const line of physical) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  expect(text).toContain("\r\n ");
}

/** The folded property stands between the first reminder's end and the second's start. */
function seatBetweenAlarms(text: string): void {
  const endOfFirst = text.indexOf("END:VALARM");
  const startOfSecond = text.indexOf("BEGIN:VALARM", endOfFirst);
  const seatAt = text.indexOf("X-SEAT");
  expect(endOfFirst).toBeGreaterThan(0);
  expect(startOfSecond).toBeGreaterThan(0);
  expect(seatAt).toBeGreaterThan(endOfFirst);
  expect(seatAt).toBeLessThan(startOfSecond);
}

describe.each(SEEDS)("the walk with seed %i", (seed) => {
  it("reads a folded parameter and two ordered reminders", () => {
    const { seat } = readOrFail(calendarOf(seed));
    const drawn = seat.params[0]!.values;
    expect(drawn[1]).toBe("East");
    expect(drawn[0]).toBe(drawnValue(seed));
    expect(seat.value).toBe("west");
  });

  it("writes the tree with a CRLF-space fold, every physical line at most 75 octets, and the property between the reminders", () => {
    const text = calendarOf(seed);
    const { root, seat } = readOrFail(text);
    const drawn = seat.params[0]!.values;
    const written = writeComponent(root);
    if (!written.ok) throw new Error(`the write was refused: ${written.reason}`);
    checkPhysical(written.text);
    seatBetweenAlarms(written.text);
    const again = readOrFail(written.text);
    expect(again.seat.params[0]!.values).toEqual(drawn);
    expect(again.seat.value).toBe("west");
  });
});
