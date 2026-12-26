import type { AttachmentWire } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askFaultOf, Reasks } from "../src/attachment-reask.js";
import type { EngineAdapter } from "../src/adapters/adapter.js";
import { OhmailEngine } from "../src/engine.js";
import { MutationRejectedError } from "../src/types.js";
import { REASK_MAX } from "../src/wire-reask.js";

const HELD_ID = "letter-held";
const noLine = () => new MutationRejectedError("offline", { code: "network", retryable: true });
const offline = askFaultOf(noLine());

beforeEach(() => { vi.useFakeTimers({ now: Date.UTC(2026, 0, 5) }); });
afterEach(() => { vi.useRealTimers(); });

/** A letter with one large file; `list` and `part` say whether the wire answers. */
function world() {
  const wire = { list: true, part: true };
  const asks = { list: 0, part: 0 };
  const file: AttachmentWire = { id: "a", filename: "a.png", contentType: "image/png", sizeBytes: 9, inline: false, contentId: "p@x", messageId: HELD_ID };
  const large = new Blob(["x"], { type: "image/png" });
  Object.defineProperty(large, "size", { value: 35 * 1024 * 1024 });
  const adapter: EngineAdapter = {
    sync: async () => ({ changes: [], cursor: "1", hasMore: false }) as never,
    mutate: async () => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async () => null,
    listAttachments: async () => { asks.list += 1; if (!wire.list) throw noLine(); return [file]; },
    fetchAttachment: async () => { asks.part += 1; if (!wire.part) throw noLine(); return large; },
  };
  const engine = new OhmailEngine({ adapter });
  /** One due ask, further on than the longest wait. */
  const later = async () => { await vi.advanceTimersByTimeAsync(300_000); engine.reaskDueParts(); await vi.advanceTimersByTimeAsync(0); };
  const state = () => {
    const held = engine.attachmentsOf(HELD_ID);
    return held.state === "ready" ? held.items[0]!.state : held.state;
  };
  return { engine, wire, asks, later, state };
}

describe("a card that answers between syncs", () => {
  /** What the record alone decides is asked here with nobody pressing: a press has the whole budget before it anyway. */
  it("a file that came gives its asks back: the picture the letter draws from it is asked again as often as before", async () => {
    const { engine, wire, asks, later, state } = world();
    await engine.loadAttachments(HELD_ID);
    wire.part = false;
    void engine.openAttachment(HELD_ID, "a", { view: true });
    for (let i = 1; i < REASK_MAX; i += 1) await later();
    wire.part = true;
    await later();
    expect([state(), asks.part]).toEqual(["ready", 1 + REASK_MAX]);

    // Closed, a file this large is let go. The letter's text wants it now, in the same visit, and nobody presses.
    engine.releasePreviews(HELD_ID);
    expect(state()).toBe("idle");
    wire.part = false;
    asks.part = 0;
    await engine.loadInlineImages(HELD_ID, ["p@x"]);
    for (let i = 0; i < REASK_MAX + 2; i += 1) await later();
    expect(asks.part, "the asks spent before the good answer were not given back").toBe(1 + REASK_MAX);
    expect(state()).toBe("failed");
  });

  it("a letter left while its list or a file of it waits is asked for nothing more", async () => {
    for (const what of ["list", "part"] as const) {
      const { engine, wire, asks, later } = world();
      wire[what] = false;
      await engine.loadAttachments(HELD_ID);
      if (what === "part") await engine.loadInlineImages(HELD_ID, ["p@x"]);
      expect(engine.reaskDueAt()).not.toBeNull();
      engine.releaseAttachments(HELD_ID);
      await later();
      expect(asks[what], what).toBe(1);
      expect(engine.reaskDueAt()).toBeNull();
    }
  });

  it("holds the count while an ask is on its way, so the cap still stops at three", () => {
    let now = Date.UTC(2026, 0, 5);
    const reasks = new Reasks(() => now);
    const later = () => { now += 300_000; reasks.due(); };
    const again = vi.fn();
    reasks.failed(HELD_ID, offline, again);
    for (let i = 0; i < 3; i += 1) {
      // Due and answered syncs while the ask is out ask nothing more.
      later();
      later();
      reasks.answered();
      expect(again).toHaveBeenCalledTimes(i + 1);
      expect(reasks.waits(HELD_ID)).toBe(false);
      expect(reasks.failed(HELD_ID, offline, again)).toBe(i < 2);
    }
    expect(again).toHaveBeenCalledTimes(3);
  });
});
