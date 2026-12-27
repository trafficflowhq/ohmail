/**
 * A cancelled practice or an offer's end of term, quoted or with an emoji behind it: the verb that
 * cancels or ends stands before trailing marks, and the marks must not hide it from the close.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "@ohmail/cal-core/found/rules";
import { intlZones } from "@ohmail/cal-core/time/zones";
import { NOW, SENT } from "./corpus/letters.js";
import { at } from "./support.js";

const zones = intlZones();

const readDe = (body: string) =>
  readFound(
    { subject: "", body, sentAt: { kind: "instant", epochMs: at(SENT) }, language: "de", place: "ohbox" },
    { zone: "Europe/Zurich", now: { kind: "instant", epochMs: at(NOW) }, zones },
  );

describe("quoted and emoji-tailed sentences", () => {
  it("offers nothing for a cancelled practice in quotation marks", () => {
    const r = readDe("„Training am 21. November um 19:30 fällt aus“");
    expect(r.findings).toHaveLength(0);
  });

  it("offers nothing for a cancelled practice with a sad emoji behind it", () => {
    const r = readDe("Training am 21. November um 19:30 fällt aus 😔");
    expect(r.findings).toHaveLength(0);
  });

  it("offers nothing for an offer that runs out, quoted, and says why", () => {
    const r = readDe("„Das Angebot läuft am 21. November um 19:30 ab“");
    expect(r.findings).toHaveLength(0);
    expect(r.notOffered[0]?.why).toBe("due");
  });

  it("still offers a plain training day in quotation marks", () => {
    const r = readDe("„Training am 21. November um 19:30“");
    expect(r.findings[0]?.key).toBe("2026-11-21T19:30");
  });
});
