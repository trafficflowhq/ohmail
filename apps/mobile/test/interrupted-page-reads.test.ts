/**
 * After an interrupted read the next complete response must still arrive: pieces gathered for a request
 * whose deadline already passed must not fill the joiner, and late first pieces of a finished request
 * must not reserve space for it. A split native event (id zero) keeps its joining.
 */
import { describe, expect, test } from "vitest";
import { GATHERING_MAX, PIECE_BYTES, framesOf } from "../src/shell/framing";
import { BridgeRefused, createChannel, type Envelope } from "../web/src/channel";

const envelope: Envelope = {
  ask: (ask) => ask,
  answer: (message) => message,
};

function deadlineTimer() {
  let fired: (() => void) | undefined;
  return {
    timers: {
      setTimeout: (fn: () => void, _ms: number) => {
        fired = fn;
        return 1;
      },
      clearTimeout: () => undefined,
    },
    fire: () => fired?.(),
  };
}

/** A port that captures listen's callback and records each posted http id; cancel posts are ignored. */
function makePort() {
  let take: (text: string) => void = () => undefined;
  const httpIds: number[] = [];
  return {
    port: {
      post(text: string): void {
        const m = JSON.parse(text) as { kind: string; id: number };
        if (m.kind === "http") httpIds.push(m.id);
      },
      listen(cb: (text: string) => void) {
        take = cb;
        return () => undefined;
      },
    },
    httpIds,
    deliver: (text: string): void => take(text),
  };
}

/** The frames of a complete answer of request `id`, cut the way the native side cuts it. */
function answerFrames(id: number): string[] {
  const text = JSON.stringify({ epoch: "w", id, ok: true, text: "x".repeat(PIECE_BYTES) });
  return framesOf(text, id, "w");
}

/** GATHERING_MAX requests die at their deadline, first piece before it or after; the next read must join whole. */
async function interruptedReads(pieceAfterDeadline: boolean): Promise<void> {
  const { timers, fire } = deadlineTimer();
  const p = makePort();
  const channel = createChannel(p.port, "w", envelope, timers);
  for (let n = 0; n < GATHERING_MAX; n += 1) {
    const dying = channel.request("http", {});
    const dyingId = p.httpIds.at(-1) as number;
    if (!pieceAfterDeadline) p.deliver(answerFrames(dyingId)[0]);
    fire();
    const err: unknown = await dying.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BridgeRefused);
    expect((err as BridgeRefused).refused).toBe("deadline");
    if (pieceAfterDeadline) p.deliver(answerFrames(dyingId)[0]);
  }
  const kept = channel.request("http", {});
  for (const f of answerFrames(p.httpIds.at(-1) as number)) p.deliver(f);
  fire();
  await expect(kept).resolves.toMatchObject({ text: "x".repeat(PIECE_BYTES) });
}

describe("a read interrupted before its pieces were gathered", () => {
  test("pieces gathered before a deadline do not fill the joiner for later reads", async () => {
    await interruptedReads(false);
  });

  test("a first piece that arrives after its request's deadline reserves no space", async () => {
    await interruptedReads(true);
  });

  test("a split event of id zero still joins and reaches the listener whole", () => {
    const p = makePort();
    const channel = createChannel(p.port, "w", envelope, { setTimeout: () => 0, clearTimeout: () => undefined });
    const seen: unknown[] = [];
    channel.on((e) => seen.push(e));
    const frames = framesOf(JSON.stringify({ epoch: "w", type: "sample", text: "x".repeat(PIECE_BYTES) }), 0, "w");
    for (const f of frames) p.deliver(f);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ type: "sample", text: "x".repeat(PIECE_BYTES) });
  });
});