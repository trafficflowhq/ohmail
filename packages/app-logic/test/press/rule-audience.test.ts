/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { msg } from "../ohbox/harness.js";
import { screenBulk } from "../../src/press/selection-screening.js";
import type { VerbContext } from "../../src/press/verb-context.js";

const NOON = new Date("2026-08-02T12:00:00.000Z");

/** A reader over the message rows only, every other collection empty. */
function readerFor(rows: EngineMessage[]) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    get: (type: string, id: string) => (type === "message" ? byId.get(id) : undefined),
    list: (type: string) => (type === "message" ? rows : []),
    entries: () => [],
    version: () => 0,
    stampOf: () => 0,
    stampExcept: () => 0,
  };
}

function contextFor(rows: EngineMessage[]): { cx: VerbContext; t: ReturnType<typeof vi.fn> } {
  const t = vi.fn((key: string) => key);
  const cx = {
    engine: { verbRead: () => readerFor(rows) },
    press: {
      rosterRef: { current: { kind: "absent" } },
      refusalCopy: { named: () => "named", unknown: () => "unknown", nobody: () => "nobody" },
      mutateSetAndReport: (writes: unknown[], say: (count: number) => string) => {
        say(writes.length);
        return Promise.resolve(writes.length);
      },
    },
    rulesTravel: false,
    t,
    toast: vi.fn(),
    demo: true,
    nowAt: () => NOON,
    tags: [],
    ownAddresses: [],
    surfaceById: new Map(),
  } as unknown as VerbContext;
  return { cx, t };
}

describe("the ruled bulk toast counts only the senders the rule covers", () => {
  it("one waiting sender with the rule and one admitted sender without", () => {
    const rows = [msg({ id: "a", folder: "ohmail/Screener" }), msg({ id: "b" })];
    const { cx, t } = contextFor(rows);
    expect(screenBulk(cx, ["a", "b"], "reads")).toBe(true);
    expect(t).toHaveBeenCalledWith(
      "screening.toastBulkRuled",
      expect.objectContaining({ place: "News", senders: 1, rules: 1 }),
    );
  });

  it("both past the gate: the unruled sentence still says every sender", () => {
    const rows = [msg({ id: "a" }), msg({ id: "b" })];
    const { cx, t } = contextFor(rows);
    expect(screenBulk(cx, ["a", "b"], "reads")).toBe(true);
    expect(t).toHaveBeenCalledWith(
      "screening.toastBulkMoved",
      expect.objectContaining({ place: "News", senders: 2 }),
    );
  });
});
