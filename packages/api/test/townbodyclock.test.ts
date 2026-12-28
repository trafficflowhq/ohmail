import { describe, expect, it, vi } from "vitest";
import { makePlaceSuggester, readPlaceQuestion } from "../src/calendar/places.js";
import { loopback } from "./_place-box.js";

type Reply = { status: number; headers: Record<string, string>; stream: { destroy: () => void } & AsyncIterable<unknown> };
const stub = vi.hoisted(() => ({ request: undefined as undefined | (() => Promise<Reply>) }));
vi.mock("@trafficflow/core/net", () => ({
  pinnedHttpRequest: () => stub.request!(),
  resolvePinUnchecked: async () => ["127.0.0.1"],
  privateNetworkPin: async () => ["127.0.0.1"],
}));
const answer = (state: string, credit: string | null) => ({ state, places: [], credit });
const emptyOk = {
  destroy: vi.fn(),
  async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ features: [] })); },
};
// One account per ask, first reply `first` then an empty ok; "stalled" holds the body on a gate, "readable" yields it at once, "left" aborts the asker.
async function draw(first: Omit<Reply, "stream">, moments: number[], mode: "stalled" | "readable" | "left") {
  const stalled = mode !== "readable";
  let open = () => {};
  let begun = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  const started = new Promise<void>((resolve) => (begun = resolve));
  async function* body(): AsyncGenerator<Buffer> {
    if (stalled) {
      begun();
      await gate;
    }
    yield Buffer.from("{}");
  }
  const queue: Reply[] = [{ ...first, stream: { destroy: vi.fn(), [Symbol.asyncIterator]: body } }];
  let asked = 0;
  stub.request = async () => {
    asked += 1;
    return queue.shift() ?? { status: 200, headers: {}, stream: emptyOk };
  };
  let elapsed = 0;
  const suggester = makePlaceSuggester(
    { address: { origin: "https://example.invalid", transport: "https" }, token: null },
    { resolver: loopback, now: () => elapsed },
  );
  const answers: { state: string; places: unknown[]; credit: string | null }[] = [];
  const calls: number[] = [];
  try {
    for (const [index, moment] of moments.entries()) {
      elapsed = moment;
      const ac = new AbortController();
      const pending = suggester.suggest(`acct-${index}`, readPlaceQuestion({ text: "basel" }), { signal: ac.signal });
      if (index === 0 && stalled) {
        await started;
        if (mode === "left") ac.abort();
        else {
          elapsed = 2000;
          await vi.advanceTimersByTimeAsync(2000);
        }
      }
      const got = await pending;
      answers.push({ state: got.state, places: got.places, credit: got.credit });
      calls.push(asked);
    }
  } finally {
    open();
  }
  return { answers, calls };
}

describe("an error body that never arrives before the deadline", () => {
  it("a stalled refusal answers by its status, and the next account is free", async () => {
    vi.useFakeTimers();
    try {
      const stalled = await draw({ status: 400, headers: {} }, [0, 3000, 22000], "stalled");
      const readable = await draw({ status: 400, headers: {} }, [0, 3000, 22000], "readable");
      expect(stalled).toEqual({ answers: [answer("ok", null), answer("ok", "osm"), answer("ok", "osm")], calls: [1, 2, 3] });
      expect(stalled).toEqual(readable);
    } finally {
      vi.useRealTimers();
    }
  });
  it("a stalled unavailable keeps the pause it asked for", async () => {
    vi.useFakeTimers();
    try {
      const first = { status: 503, headers: { "retry-after": "20" } };
      const stalled = await draw(first, [0, 8000, 22000], "stalled");
      const readable = await draw(first, [0, 8000, 22000], "readable");
      expect(stalled).toEqual({ answers: [answer("down", null), answer("down", null), answer("ok", "osm")], calls: [1, 1, 2] });
      expect(stalled).toEqual(readable);
    } finally {
      vi.useRealTimers();
    }
  });
  it("an asker who left holds nothing back", async () => {
    vi.useFakeTimers();
    try {
      const drawn = await draw({ status: 503, headers: { "retry-after": "20" } }, [0, 8000], "left");
      expect(drawn).toEqual({ answers: [answer("down", null), answer("ok", "osm")], calls: [1, 2] });
    } finally {
      vi.useRealTimers();
    }
  });
});