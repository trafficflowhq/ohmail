import { describe, expect, test } from "vitest";
import { BridgeRefused, createChannel, type Envelope } from "../web/src/channel";

/** A port that can throw on post, with the frames it accepted. */
function makePort(post: (text: string) => void) {
  return {
    post,
    listen: (_take: (text: string) => void) => () => undefined,
  };
}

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

describe("a waiting request when native cancellation fails", () => {
  test("a deadline still refuses when the cancel post throws", async () => {
    const { timers, fire } = deadlineTimer();
    const seen: Error[] = [];
    const port = makePort((text) => {
      const m = JSON.parse(text) as { kind: string };
      if (m.kind === "cancel") throw new Error("gone");
    });
    const channel = createChannel(port, "epoch-one", envelope, timers);
    const p = channel.request("http", {}).catch((e: Error) => {
      seen.push(e);
    });
    fire();
    await Promise.resolve();
    expect(seen.length).toBe(1);
    expect(seen[0]).toBeInstanceOf(BridgeRefused);
    expect((seen[0] as BridgeRefused).refused).toBe("deadline");
    fire();
    await Promise.resolve();
    expect(seen.length).toBe(1);
    await p;
  });

  test("an abort with a working port refuses once and cancels once", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const port = makePort((text) => {
      sent.push(JSON.parse(text) as Record<string, unknown>);
    });
    const controller = new AbortController();
    const channel = createChannel(port, "epoch-one", envelope);
    const seen: Error[] = [];
    const p = channel
      .request("http", {}, { signal: controller.signal })
      .catch((e: Error) => {
        seen.push(e);
      });
    controller.abort();
    await Promise.resolve();
    expect(seen.length).toBe(1);
    expect((seen[0] as BridgeRefused).refused).toBe("aborted");
    const cancels = sent.filter((m) => m.kind === "cancel");
    expect(cancels.length).toBe(1);
    expect(cancels[0]?.of).toBe(1);
    await p;
  });
});