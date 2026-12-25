import type { AttachmentWire } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import type { EngineAdapter } from "../src/adapters/adapter.js";
import { OhmailEngine } from "../src/engine.js";

/**
 * Opening a letter asks for its pictures while a first picture is still loading, and opening a
 * quoted part then exposes one more. The saved ask carries the new id, but the pass already in
 * flight never sees it: the second picture is fetched by nobody and stays blank.
 */

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const LOGO = "logo@corp";
const CHART = "chart@corp";

function wire(id: string, cid: string): AttachmentWire {
  return {
    id,
    filename: `${id}.png`,
    contentType: "image/png",
    sizeBytes: PNG.length,
    inline: true,
    contentId: cid,
    messageId: "m1",
  };
}

function rig() {
  const calls = { part: [] as string[] };
  const adapter: EngineAdapter = {
    sync: async () => ({ changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "1", hasMore: false, serverTime: new Date().toISOString() }) as never,
    mutate: async () => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async () => null,
    listAttachments: async () => [wire("a1", LOGO), wire("a2", CHART)],
    fetchAttachment: async (id: string) => {
      calls.part.push(id);
      return new Blob([PNG], { type: "image/png" });
    },
  };
  return { engine: new OhmailEngine({ adapter }), calls };
}

const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function mintDistinct() {
  let n = 0;
  return vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:unfolded-${++n}`);
}

describe("a picture exposed while the first picture is still loading", () => {
  it("a list grown mid-pass fetches the new part too, once", async () => {
    const spy = mintDistinct();
    try {
      const { engine, calls } = rig();
      // One synchronous turn: the first ask, then the grown list, then the same list again.
      const first = engine.loadInlineImages("m1", [LOGO]);
      const grown = engine.loadInlineImages("m1", [LOGO, CHART]);
      const same = engine.loadInlineImages("m1", [LOGO, CHART]);
      await Promise.all([first, grown, same]);
      await vi.waitFor(() => {
        expect(engine.inlineImagesOf("m1").has(CHART)).toBe(true);
      }, { interval: 5, timeout: 300 });
      expect([...engine.inlineImagesOf("m1").keys()].sort()).toEqual([CHART, LOGO].sort());
      expect(calls.part).toEqual(["a1", "a2"]);
      engine.dispose();
    } finally {
      spy.mockRestore();
    }
  });

  it("the same list asked twice before settlement schedules no extra work", async () => {
    const spy = mintDistinct();
    try {
      const { engine, calls } = rig();
      const first = engine.loadInlineImages("m1", [LOGO]);
      const twice = engine.loadInlineImages("m1", [LOGO]);
      await Promise.all([first, twice]);
      await settle();
      expect(calls.part).toEqual(["a1"]);
      expect(engine.inlineImagesOf("m1").size).toBe(1);
      expect(engine.inlineImagesOf("m1").has(LOGO)).toBe(true);
      engine.dispose();
    } finally {
      spy.mockRestore();
    }
  });
});