import { afterEach, describe, expect, it, vi } from "vitest";
import { ATTACHMENT_IDLE_MS as IDLE_MS, HttpAdapter } from "../src/adapters/http-adapter.js";
import { MutationRejectedError } from "../src/types.js";

/**
 * AN ATTACHMENT THAT STOPS COMING ENDS AS FAILED. The header deadline ends when the ANSWER
 * arrives; the body is read afterwards, and a server or a network that sends the headers and
 * then nothing used to hang the read for the life of the tab — no failure, no Try again.
 * The body read now carries an idle deadline of its own: silence that long ends the read as
 * retryable, a body that keeps coming at any speed is never cut, and an abort ends it at once.
 */

const flush = async (turns = 12): Promise<void> => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

function adapterOn(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>): HttpAdapter {
  return new HttpAdapter({ baseUrl: "http://api.test", fetch: fetchImpl });
}

function streamResponse(stream: ReadableStream<Uint8Array>, type = "application/pdf"): Response {
  return new Response(stream, { status: 200, headers: { "content-type": type } });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a body that stops coming ends the read", () => {
  it("allows thirty seconds without another attachment byte", () => {
    expect(IDLE_MS).toBe(30_000);
  });

  it("a body that stops coming ends the read as one that can be tried again", async () => {
    vi.useFakeTimers();
    let cancelled = false;
    let given = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        // Two pieces, then nothing — the shape a dead connection leaves: fed, then silent.
        if (given < 2) {
          controller.enqueue(new Uint8Array([0x61 + given]));
          given += 1;
        }
      },
      cancel() {
        cancelled = true;
      },
    });
    const adapter = adapterOn(async () => streamResponse(stream));
    const settled = adapter.fetchAttachment("a1").then(
      () => undefined,
      (err: unknown) => err,
    );
    await flush();
    await vi.advanceTimersByTimeAsync(IDLE_MS + 1);
    const err = await settled;
    // The same kind of error fetchAttachment throws when the answer itself is late.
    expect(err).toBeInstanceOf(MutationRejectedError);
    expect((err as MutationRejectedError).code).toBe("timeout");
    expect((err as MutationRejectedError).retryable).toBe(true);
    expect(cancelled).toBe(true);
  });

  it("a slow body that keeps coming is never cut", async () => {
    vi.useFakeTimers();
    const pieces: Uint8Array[] = [];
    for (let i = 0; i < 30; i++) {
      pieces.push(new Uint8Array([i, (i * 7) % 251, 255 - i]));
    }
    // One chain, one piece every 20 s for ten minutes: slow, but never silent for the idle bound.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const feed = (i: number): void => {
          if (i >= pieces.length) {
            controller.close();
            return;
          }
          setTimeout(() => {
            if (controller.desiredSize === null) return;
            controller.enqueue(pieces[i]!);
            feed(i + 1);
          }, 20_000);
        };
        feed(0);
      },
    });
    const adapter = adapterOn(async () => streamResponse(stream));
    const done = adapter.fetchAttachment("a1");
    await flush();
    for (let i = 0; i < 30; i++) {
      await vi.advanceTimersByTimeAsync(20_000);
    }
    const blob = await done;
    expect(blob.type).toBe("application/pdf");
    const expected = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of pieces) {
      expected.set(p, at);
      at += p.length;
    }
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(expected);
  });

  it("a person's abort of the request ends it at once, as today", async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | undefined;
    const adapter = adapterOn((_url, init) => {
      seen = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("This operation was aborted", "AbortError"));
        });
      });
    });
    const settled = adapter.fetchAttachment("a1").then(
      () => undefined,
      (err: unknown) => err,
    );
    await flush();
    expect(seen).toBeInstanceOf(AbortSignal);
    // Node's AbortSignal has no instance abort(); the abort event is what a transport listens for.
    seen!.dispatchEvent(new Event("abort"));
    const err = await settled;
    // The abort's own error, carried through the request's wrap — not the idle timeout's.
    expect(err).toBeInstanceOf(MutationRejectedError);
    expect((err as MutationRejectedError).message).toMatch(/abort/i);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("an answer without a readable stream is read as today", async () => {
    const empty = adapterOn(async () => new Response(null, { status: 200 }));
    const blob = await empty.fetchAttachment("a1");
    expect(blob.size).toBe(0);

    // A body with no getReader — the React Native shape — goes through responseBlob untouched.
    const carrier = new Blob([new Uint8Array([1, 2, 3])], { type: "application/pdf" });
    const shaped = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/pdf" }),
      body: {},
      blob: async () => carrier,
    } as unknown as Response;
    const native = adapterOn(async () => shaped);
    expect(await native.fetchAttachment("a1")).toBe(carrier);
  });
});

describe("an answer that is not the whole file", () => {
  it.each([
    [206, { "content-range": "bytes 0-1/6" }], [203, {}], [201, {}],
  ])("%i is a failed read that can be tried again, never a file", async (status, headers) => {
    const adapter = adapterOn(async () => new Response("%P", { status, headers: { "content-type": "application/pdf", ...headers } }));
    for (const read of [() => adapter.fetchAttachment("a1"), () => adapter.fetchAllAttachments("m1")]) {
      const err = await read().then(() => undefined, (e: unknown) => e);
      expect(err).toBeInstanceOf(MutationRejectedError);
      expect(err).toMatchObject({ code: "network", retryable: true, status });
    }
  });
});

describe("a file is asked for once down here", () => {
  it("a busy answer goes back with its wait, for the engine to ask again only while it still may", async () => {
    vi.useFakeTimers();
    let asked = 0;
    const adapter = adapterOn(async () => {
      asked += 1;
      return new Response(JSON.stringify({ error: { code: "rate_limited", message: "slow down" } }), {
        status: 429, headers: { "content-type": "application/json", "retry-after": "1" },
      });
    });
    const settled = adapter.fetchAttachment("a1").then(() => undefined, (err: unknown) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await settled).toMatchObject({ status: 429, retryAfterMs: 1_000 });
    expect(asked).toBe(1);
  });
});
