import type { AttachmentWire } from "@ohmail/wire";
import { describe, it, expect, vi } from "vitest";
import { OhmailEngine, type StagedPreview } from "../src/engine.js";
import { MutationRejectedError } from "../src/types.js";
import type { EngineAdapter } from "../src/adapters/adapter.js";

/**
 * A SAVE WHERE A SHELL HOLDS THE FILES TAKES NO BYTES INTO THE WINDOW, AND THE TILE SAYS WHAT IS HAPPENING. The part is
 * fetched through the one read (`stagePartsWith`): the item reads `loading` meanwhile, a refusal lands on it as any
 * fetch refusal does, and the save itself runs once the file is held, on an item that stays `ready` and reads
 * `saving`. A part the window already shows keeps its state and its bytes through the save, as a browser's download
 * leaves the page alone; a save the shell refuses is the press's to say.
 */

function makeAdapter(fetched: string[]): EngineAdapter {
  return {
    sync: async () => ({ changes: [], cursor: "1", hasMore: false }) as never,
    mutate: async () => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async () => null,
    listAttachments: async () => [wire()],
    fetchAttachment: async (id) => { fetched.push(id); return new Blob(["x"]); },
  };
}

function wire(): AttachmentWire {
  return { id: "a1", filename: "clip.mp4", contentType: "video/mp4", sizeBytes: 40 * 1024 * 1024, inline: false, messageId: "m1" };
}

function stateOf(engine: OhmailEngine): string | undefined {
  const held = engine.attachmentsOf("m1");
  return held.state === "ready" ? held.items[0]?.state : undefined;
}

function itemOf(engine: OhmailEngine) {
  const held = engine.attachmentsOf("m1");
  return held.state === "ready" ? held.items[0] : undefined;
}

const ticks = async (): Promise<void> => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

describe("deliverAttachment — a save by id", () => {
  it("a press during a preview's fetch waits for it, then saves", async () => {
    const fetched: string[] = [];
    const engine = new OhmailEngine({ adapter: makeAdapter(fetched) });
    await engine.loadAttachments("m1");
    const preview = engine.openAttachment("m1", "a1");
    let saves = 0;
    const answer = await engine.deliverAttachment("m1", "a1", async () => { saves += 1; return true as const; });
    await preview;
    expect(answer).toBe(true);
    expect(saves).toBe(1);
    expect(stateOf(engine)).toBe("ready");
  });

  /** An engine whose shell fetches the files, each stage answered by `stage`. */
  async function shelled(stage: () => Promise<StagedPreview> = async () => ({ kind: "file" })) {
    const fetched: string[] = [];
    const engine = new OhmailEngine({ adapter: makeAdapter(fetched) });
    let staged = 0;
    engine.stagePartsWith(async () => { staged += 1; return stage(); });
    await engine.loadAttachments("m1");
    return { engine, fetched, staged: () => staged };
  }

  it("reads loading while the shell fetches, saving while it saves, and brings nothing into the window", async () => {
    let engine: OhmailEngine;
    let fetching: string | undefined;
    const world = await shelled(async () => { fetching = stateOf(engine); return { kind: "file" }; });
    engine = world.engine;
    let during: ReturnType<typeof itemOf>;
    const answer = await engine.deliverAttachment("m1", "a1", async () => {
      during = itemOf(engine);
      return true as const;
    });
    expect(answer).toBe(true);
    expect(fetching).toBe("loading");
    expect(during).toMatchObject({ state: "ready", saving: true });
    expect(itemOf(engine)).toMatchObject({ state: "ready" });
    expect(itemOf(engine)?.saving).toBeUndefined();
    expect(world.fetched).toEqual([]);
    expect(engine.attachmentBlobOf("m1", "a1")).toBeUndefined();
    await engine.deliverAttachment("m1", "a1", async () => true);
    expect(world.staged(), "a second save fetched the file again").toBe(1);
  });

  it("a refusal at the ceiling is too_large, and too_large is never asked again", async () => {
    const { engine, staged } = await shelled(async () => { throw new MutationRejectedError("over the limit", { status: 413, code: "payload_too_large" }); });
    let saves = 0;
    const save = async () => { saves += 1; return true; };
    expect(await engine.deliverAttachment("m1", "a1", save)).toBeUndefined();
    expect(stateOf(engine)).toBe("too_large");
    await engine.deliverAttachment("m1", "a1", save, { retry: true });
    expect([staged(), saves]).toEqual([1, 0]);
  });

  it("any other refusal is failed with its facts, and only a retry asks again", async () => {
    let gone = true;
    const { engine, staged } = await shelled(async () => {
      if (gone) throw new MutationRejectedError("the message moved", { status: 404, code: "not_found", retryable: true });
      return { kind: "file" };
    });
    let saves = 0;
    const save = async () => { saves += 1; return true; };
    await engine.deliverAttachment("m1", "a1", save);
    expect(itemOf(engine)).toMatchObject({ state: "failed", code: "not_found", status: 404, retryable: true });
    await engine.deliverAttachment("m1", "a1", save);
    expect([staged(), saves]).toEqual([1, 0]);
    gone = false;
    expect(await engine.deliverAttachment("m1", "a1", save, { retry: true })).toBe(true);
    expect([staged(), saves]).toEqual([2, 1]);
    expect(stateOf(engine)).toBe("ready");
  });

  it("a save refused busy waits for a connection and lands, never shown as failed", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const { engine } = await shelled(async () => {
        calls += 1;
        if (calls === 1) throw new MutationRejectedError("busy", { status: 429, code: "mailbox_busy", retryable: true, retryAfterMs: 1000 });
        return { kind: "file" };
      });
      const states: string[] = [];
      const stop = engine.subscribe(() => states.push(stateOf(engine) ?? "none"));
      let saves = 0;
      const save = engine.deliverAttachment("m1", "a1", async () => { saves += 1; return true as const; });
      await vi.advanceTimersByTimeAsync(5_000);
      stop();
      expect(await save).toBe(true);
      expect([calls, saves]).toEqual([2, 1]);
      expect(states).not.toContain("failed");
      expect(stateOf(engine)).toBe("ready");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a second press while one is saving is not a second save", async () => {
    const engine = new OhmailEngine({ adapter: makeAdapter([]) });
    await engine.loadAttachments("m1");
    let release: () => void = () => {};
    let calls = 0;
    const first = engine.deliverAttachment("m1", "a1", () => { calls += 1; return new Promise<true>((r) => { release = () => r(true); }); });
    await ticks();
    const second = await engine.deliverAttachment("m1", "a1", async () => { calls += 1; return true; });
    release();
    expect(await first).toBe(true);
    expect(second).toBeUndefined();
    expect(calls).toBe(1);
  });
});

describe("deliverAttachment — a save of a part this window already shows", () => {
  it("leaves it ready with the same bytes: `saving` while the shell saves, and nothing else moves", async () => {
    const fetched: string[] = [];
    const engine = new OhmailEngine({ adapter: makeAdapter(fetched) });
    await engine.loadAttachments("m1");
    await engine.openAttachment("m1", "a1");
    const blob = engine.attachmentBlobOf("m1", "a1");
    expect(blob).toBeDefined();
    const states: string[] = [];
    const stop = engine.subscribe(() => states.push(stateOf(engine) ?? "none"));
    let during: ReturnType<typeof itemOf>;
    const answer = await engine.deliverAttachment("m1", "a1", async () => { during = itemOf(engine); return true as const; });
    stop();
    expect(answer).toBe(true);
    expect(during).toMatchObject({ state: "ready", saving: true });
    expect(states, "the item left ready while the shell saved").not.toContain("loading");
    expect(itemOf(engine)?.state).toBe("ready");
    expect(itemOf(engine)?.saving).not.toBe(true);
    expect(engine.attachmentBlobOf("m1", "a1"), "the save replaced the bytes on screen").toBe(blob);
    expect(fetched).toEqual(["a1"]);
  });

  it("a refusal leaves it ready and answers `refused`'s word for the press; without one, nothing", async () => {
    const engine = new OhmailEngine({ adapter: makeAdapter([]) });
    await engine.loadAttachments("m1");
    await engine.openAttachment("m1", "a1");
    const refused = new MutationRejectedError("the mail server did not answer", { status: 502, code: "upstream_unavailable", retryable: true });
    const seen: unknown[] = [];
    const answer = await engine.deliverAttachment("m1", "a1", async (): Promise<string> => { throw refused; }, {
      refused: (err) => { seen.push(err); return "not saved"; },
    });
    expect(answer).toBe("not saved");
    expect(seen).toEqual([refused]);
    expect(itemOf(engine), "the refusal replaced the part on screen").toMatchObject({ state: "ready" });
    expect(itemOf(engine)?.code).toBeUndefined();
    expect(await engine.deliverAttachment("m1", "a1", async () => { throw refused; })).toBeUndefined();
    expect(stateOf(engine)).toBe("ready");
    expect(itemOf(engine)?.saving).not.toBe(true);
  });

  it("two presses that waited on the preview's fetch are one save", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const adapter: EngineAdapter = { ...makeAdapter([]), fetchAttachment: async () => { await gate; return new Blob(["x"]); } };
    const engine = new OhmailEngine({ adapter });
    await engine.loadAttachments("m1");
    const preview = engine.openAttachment("m1", "a1");
    let calls = 0;
    const first = engine.deliverAttachment("m1", "a1", async () => { calls += 1; return true as const; });
    const second = engine.deliverAttachment("m1", "a1", async () => { calls += 1; return true as const; });
    release();
    await preview;
    expect(await first).toBe(true);
    expect(await second).toBeUndefined();
    expect(calls).toBe(1);
  });

  it("a preview closed and opened again while the save runs shows the held file, rather than waiting on the save", async () => {
    const engine = new OhmailEngine({ adapter: makeAdapter([]) });
    await engine.loadAttachments("m1");
    const url = `attachment-preview://localhost/${"ab".repeat(16)}`;
    let staged = 0;
    const stage = async (): Promise<StagedPreview> => { staged += 1; return { kind: "url", url, size: 4, release: () => {} }; };
    engine.stagePartsWith(stage);
    await engine.stageAttachment("m1", "a1", stage);
    let finish: () => void = () => {};
    const save = engine.deliverAttachment("m1", "a1", () => new Promise<true>((r) => { finish = () => r(true); }));
    await ticks();
    engine.releasePreviews("m1");
    expect(stateOf(engine)).toBe("ready");
    let shown = false;
    const reopened = engine.stageAttachment("m1", "a1", stage).then(() => { shown = true; });
    await ticks();
    expect(shown, "the second open waited on the save").toBe(true);
    expect(staged, "a file that is held was staged again").toBe(1);
    await reopened;
    expect(itemOf(engine)).toMatchObject({ state: "ready", objectUrl: url });
    finish();
    expect(await save).toBe(true);
    expect(itemOf(engine)).toMatchObject({ state: "ready", objectUrl: url });
    expect(itemOf(engine)?.saving).not.toBe(true);
  });
});
