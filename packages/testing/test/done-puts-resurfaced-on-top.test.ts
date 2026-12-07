import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import {
  OhmailEngine,
  conversationKeyOf,
  inverseMutations,
  isResurfaced,
  ohboxRows,
  ohboxView,
} from "@ohmail/client-engine";
import { DEMO_NOW, FixturesAdapter } from "@ohmail/testing/adapter";

/**
 * DONE ON A RESURFACED LETTER PUTS IT AT THE TOP OF EARLIER (2026-12-07). The letter came back and
 * was dealt with just now, so Earlier places it by that moment (`openReadAt`, the shared place key
 * the server writes in the read's own transaction) and not at the day it first arrived. The
 * overlay paints the same place in the press's first frame, so the row does not file deep and
 * jump back up when the server answers. A glance places nothing, a read of a letter that never
 * came back keeps arrival order, and Undo puts it back under Resurfaced.
 */

async function started(): Promise<OhmailEngine> {
  const engine = new OhmailEngine({
    adapter: new FixturesAdapter({ now: () => DEMO_NOW }),
    now: () => DEMO_NOW,
  });
  await engine.start();
  return engine;
}

/** The oldest lone letter under Earlier: the row whose top and arrival slot differ the most. */
function oldestLoneEarlier(engine: OhmailEngine): EngineMessage {
  const rows = ohboxRows(engine.read()).earlier.filter((r) => r.members.length === 1);
  expect(rows.length, "the demo's Earlier needs two lone letters").toBeGreaterThan(1);
  return rows[rows.length - 1]!.members[0]!;
}

const earlierKeys = (engine: OhmailEngine): string[] => ohboxRows(engine.read()).earlier.map((r) => r.key);
const earlierIds = (engine: OhmailEngine): string[] =>
  ohboxView(engine.read()).previouslySeen.map((m) => m.id);
const message = (engine: OhmailEngine, id: string): EngineMessage =>
  engine.read().get<EngineMessage>("message", id)!;

async function resurfaced(engine: OhmailEngine): Promise<EngineMessage> {
  const letter = oldestLoneEarlier(engine);
  expect(earlierIds(engine)[0], "the premise: the letter is not already first").not.toBe(letter.id);
  await engine.mutate({ kind: "triage_set", messageId: letter.id, state: "resurfaced" });
  expect(ohboxView(engine.read()).resurfaced.map((m) => m.id)).toContain(letter.id);
  return message(engine, letter.id);
}

describe("Done on a resurfaced letter, in the engine", () => {
  it("files it FIRST under Earlier, and the place is the shared openReadAt", async () => {
    const engine = await started();
    const letter = await resurfaced(engine);
    const done: EngineMutation = { kind: "mark_seen", messageIds: [letter.id], unread: false };
    const res = await engine.mutate(done);
    expect(res.status).toBe("confirmed");

    const after = message(engine, letter.id);
    expect(isResurfaced(after), "Done spends the pin").toBe(false);
    expect(after.openReadAt, "Done wrote no place: the letter files at its arrival").toEqual(
      expect.any(String),
    );
    expect(earlierIds(engine)[0], "the letter is not at the top of Earlier").toBe(letter.id);
    expect(ohboxRows(engine.read()).earlier[0]!.members.map((m) => m.id)).toEqual([letter.id]);
  });

  it("paints the place in the press's first frame, before the answer", async () => {
    const engine = await started();
    const letter = await resurfaced(engine);
    const pending = engine.mutate({ kind: "mark_seen", messageIds: [letter.id], unread: false });
    expect(earlierIds(engine)[0], "the first frame filed it at its arrival").toBe(letter.id);
    await pending;
    expect(earlierIds(engine)[0]).toBe(letter.id);
  });

  it("Undo puts it back under Resurfaced, and Earlier as it was", async () => {
    const engine = await started();
    const before = earlierKeys(engine);
    const letter = await resurfaced(engine);
    const done: EngineMutation = { kind: "mark_seen", messageIds: [letter.id], unread: false };
    const undo = inverseMutations(engine.verbRead(), done);
    await engine.mutate(done);
    expect(earlierIds(engine)[0]).toBe(letter.id);

    for (const m of undo) await engine.mutate(m);
    expect(ohboxView(engine.read()).resurfaced.map((m) => m.id)).toEqual([letter.id]);
    expect(message(engine, letter.id).openReadAt ?? null, "the re-pin takes the place away").toBeNull();
    expect(earlierKeys(engine)).toEqual(before.filter((k) => k !== conversationKeyOf(letter)));
  });

  it("a glance reads the pinned letter and places nothing", async () => {
    const engine = await started();
    const letter = await resurfaced(engine);
    await engine.mutate({ kind: "mark_seen", messageIds: [letter.id], unread: false, via: "glance" });
    expect(isResurfaced(message(engine, letter.id))).toBe(true);
    expect(message(engine, letter.id).openReadAt ?? null).toBeNull();
  });

  it("the plain case: a read of a letter that never came back keeps its arrival slot", async () => {
    const engine = await started();
    const letter = oldestLoneEarlier(engine);
    const before = earlierIds(engine);
    await engine.mutate({ kind: "mark_seen", messageIds: [letter.id], unread: true });
    await engine.mutate({ kind: "mark_seen", messageIds: [letter.id], unread: false });
    expect(message(engine, letter.id).openReadAt ?? null).toBeNull();
    expect(earlierIds(engine)).toEqual(before);
  });
});
