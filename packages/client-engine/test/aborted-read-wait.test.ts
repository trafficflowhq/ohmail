import { describe, expect, it, vi } from "vitest";
import { retryingRead } from "../src/adapters/retrying-read.js";

/** A refusal naming a minute, then the answer it was waiting for. */
const refusal = (): Response => new Response("{}", { status: 429, headers: { "retry-after": "60" } });
const answer = (): Response => new Response("{}", { status: 200 });

describe("an aborted read wait", () => {
  it("settles on the abort reason, leaves no timer and no second call", async () => {
    vi.useFakeTimers();
    try {
      const answers = [refusal(), answer()];
      let asked = 0;
      const read = retryingRead<RequestInit>(async () => { asked++; return answers.shift()!; });
      const controller = new AbortController();
      const gone = new Error("the body read was cancelled");
      let settled: { res?: number; reason?: unknown } = {};
      read("/bodies/b1", { signal: controller.signal }).then(
        (res) => { settled = { res: res.status }; },
        (err: unknown) => { settled = { reason: err }; },
      );
      await vi.advanceTimersByTimeAsync(0);
      controller.abort(gone);
      await vi.advanceTimersByTimeAsync(0);
      expect(settled.res, "no answer arrived").toBeUndefined();
      expect(settled.reason).toBe(gone);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(asked, "the transport was not asked a second time").toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("without an abort waits the full interval and asks twice", async () => {
    vi.useFakeTimers();
    try {
      const answers = [refusal(), answer()];
      let asked = 0;
      const read = retryingRead<RequestInit>(async () => { asked++; return answers.shift()!; });
      let status: number | undefined;
      read("/bodies/b1").then((res) => { status = res.status; });
      await vi.advanceTimersByTimeAsync(59_999);
      expect(asked).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(asked).toBe(2);
      expect(status).toBe(200);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an injected wait that aborts the signal hands back its reason after one call", async () => {
    const controller = new AbortController();
    const gone = new Error("cancelled inside the injected wait");
    const answers = [refusal(), answer()];
    let asked = 0;
    const read = retryingRead<RequestInit>(
      async () => { asked++; return answers.shift()!; },
      { waitFor: async () => { controller.abort(gone); } },
    );
    await expect(read("/bodies/b1", { signal: controller.signal })).rejects.toBe(gone);
    expect(asked).toBe(1);
  });

  it("ends an injected wait that never settles when the signal aborts", async () => {
    const controller = new AbortController();
    const gone = new Error("cancelled while the injected wait stands");
    const read = retryingRead<RequestInit>(async () => refusal(), { waitFor: () => new Promise(() => {}) });
    const reading = read("/bodies/b1", { signal: controller.signal });
    setTimeout(() => controller.abort(gone), 0);
    await expect(reading).rejects.toBe(gone);
  });

  it("hears a wait that aborts the signal and fails at once", async () => {
    const controller = new AbortController();
    const gone = new Error("cancelled at once");
    const unheard: unknown[] = [];
    const hear = (reason: unknown): void => { unheard.push(reason); };
    process.on("unhandledRejection", hear);
    try {
      const read = retryingRead<RequestInit>(async () => refusal(), {
        waitFor: async () => { controller.abort(gone); throw new Error("the wait failed too"); },
      });
      await expect(read("/bodies/b1", { signal: controller.signal })).rejects.toBe(gone);
      await new Promise((resolve) => { setTimeout(resolve, 10); });
      expect(unheard).toEqual([]);
    } finally {
      process.off("unhandledRejection", hear);
    }
  });

  it("reads a null signal as none", async () => {
    const answers = [refusal(), answer()];
    const read = retryingRead<RequestInit>(async () => answers.shift()!, { waitFor: async () => {} });
    expect((await read("/bodies/b1", { signal: null })).status).toBe(200);
  });

  it("leaves no listener on the signal after an abort", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const live = new Set<unknown>();
      const { signal } = controller;
      const add = signal.addEventListener.bind(signal);
      vi.spyOn(signal, "addEventListener").mockImplementation((type: string, heard: unknown, how?: unknown) => {
        if (!(how as { once?: boolean } | undefined)?.once) live.add(heard);
        add(type, heard as () => void, how as AddEventListenerOptions);
      });
      const reading = retryingRead<RequestInit>(async () => refusal())("/bodies/b1", { signal });
      const ended = expect(reading).rejects.toBeDefined();
      await vi.advanceTimersByTimeAsync(0);
      controller.abort();
      await ended;
      expect(live.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
