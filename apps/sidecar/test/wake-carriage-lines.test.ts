import { describe, expect, it, vi } from "vitest";
import { startCloudWake } from "../src/cloud-wake.js";

/**
 * THE WAKE STREAM WHEN LINES END ON BARE CARRIAGE RETURNS. The parser used to wait for a newline,
 * so a frame whose ends are all bare CRs never dispatched. These two shapes — CR ends everywhere,
 * and one LF of a CRLF landing in the chunk after its CR — must kick the mirror the same as LF.
 */

/** An SSE body the test writes into by hand (the sister test's seam). */
function sseBody() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    stream,
    send(text: string): void {
      controller.enqueue(enc.encode(text));
    },
    end(): void {
      try {
        controller.close();
      } catch {
        /* already closed */
      }
    },
  };
}

const flush = async (): Promise<void> => {
  // The parser hops the microtask queue per chunk; a couple of turns settles it.
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("startCloudWake on carriage-return line ends", () => {
  it("dispatches a sync frame whose every line ends on a bare CR", async () => {
    const body = sseBody();
    const onWake = vi.fn();
    const wake = startCloudWake({
      auth: { authedFetch: async () => new Response(body.stream, { status: 200 }) },
      onWake,
    });
    try {
      await flush();
      body.send("event: sync\r");
      body.send("data: {}\r");
      await flush();
      expect(onWake.mock.calls.length, "the frame dispatched before its blank line arrived").toBe(0);
      body.send("\r");
      await flush();
      expect(onWake, "the blank CR line did not dispatch the frame").toHaveBeenCalledTimes(1);
    } finally {
      wake.stop();
      body.end();
    }
  });

  it("takes one LF after a CR as part of that same end, split across reads", async () => {
    const body = sseBody();
    const onWake = vi.fn();
    const wake = startCloudWake({
      auth: { authedFetch: async () => new Response(body.stream, { status: 200 }) },
      onWake,
    });
    try {
      await flush();
      body.send("event: sync\r");
      body.send("\ndata: {}\r");
      await flush();
      expect(onWake.mock.calls.length, "the frame dispatched before the blank line closed").toBe(0);
      body.send("\n\r");
      body.send("\n");
      await flush();
      expect(onWake).toHaveBeenCalledTimes(1);
      body.send("event: ping\n\n");
      await flush();
      expect(onWake.mock.calls.length, "a ping frame after the sync kicked the mirror").toBe(1);
    } finally {
      wake.stop();
      body.end();
    }
  });
});