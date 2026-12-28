import { describe, expect, it, vi } from "vitest";
import { makePlaceSuggester, readPlaceQuestion } from "../src/calendar/places.js";
import { loopback } from "./_place-box.js";

type StubStream = { destroy: ReturnType<typeof vi.fn> };
type Tracked = { stream: StubStream & AsyncIterable<unknown>; read: () => boolean };
interface Reply {
  status: number;
  headers: Record<string, string>;
  stream: StubStream;
}

const stub = vi.hoisted(() => ({ request: undefined as undefined | (() => Promise<Reply>) }));
vi.mock("@trafficflow/core/net", () => ({
  pinnedHttpRequest: () => stub.request!(),
  resolvePinUnchecked: async () => ["127.0.0.1"],
  privateNetworkPin: async () => ["127.0.0.1"],
}));

// A body that reads as `json`, or one that breaks; a note of whether it was read at all.
function streamOf(json: string | null): Tracked {
  let read = false;
  return {
    stream: {
      destroy: vi.fn(),
      async *[Symbol.asyncIterator]() {
        read = true;
        if (json === null) throw new Error("the body broke");
        yield Buffer.from(json);
      },
    },
    read: () => read,
  };
}
const wanted = (states: string[]) => states.map((s) => ({ state: s, places: [], credit: s === "ok" ? "osm" : null }));

// One question at each moment through a fresh suggester: the first reply is `first`, then an empty ok.
async function draw(first: Omit<Reply, "stream">, tracked: Tracked) {
  const okStream = streamOf(JSON.stringify({ features: [] }));
  const queue: Reply[] = [{ ...first, stream: tracked.stream }];
  let asked = 0;
  stub.request = async () => {
    asked += 1;
    return queue.shift() ?? { status: 200, headers: {}, stream: okStream.stream };
  };
  let elapsed = 0;
  const suggester = makePlaceSuggester(
    { address: { origin: "https://example.invalid", transport: "https" }, token: null },
    { resolver: loopback, now: () => elapsed },
  );
  const answers: { state: string; places: unknown[]; credit: string | null }[] = [];
  const calls: number[] = [];
  for (const moment of [0, 5000, 20000]) {
    elapsed = moment;
    const answer = await suggester.suggest("acct-1", readPlaceQuestion({ text: "basel" }));
    answers.push({ state: answer.state, places: answer.places, credit: answer.credit });
    calls.push(asked);
  }
  return { answers, calls, read: tracked.read(), destroyed: tracked.stream.destroy.mock.calls.length };
}

describe("an error body that breaks mid-read", () => {
  it("a broken throttle keeps its hold and asks once, as an intact one does", async () => {
    const whole = await draw({ status: 429, headers: { "retry-after": "20" } }, streamOf("{}"));
    const torn = await draw({ status: 429, headers: { "retry-after": "20" } }, streamOf(null));
    expect(torn.answers).toEqual(wanted(["busy", "busy", "ok"]));
    expect(torn.calls).toEqual([1, 1, 2]);
    expect(whole.answers).toEqual(torn.answers);
    expect(whole.calls).toEqual(torn.calls);
    expect(whole.read).toBe(false);
    expect(whole.destroyed).toBe(1);
  });
  it("a broken server error is the same as an intact one, and the stream is left unread", async () => {
    const whole = await draw({ status: 502, headers: { "retry-after": "20" } }, streamOf("{}"));
    const torn = await draw({ status: 502, headers: { "retry-after": "20" } }, streamOf(null));
    expect(torn.answers).toEqual(wanted(["down", "down", "ok"]));
    expect(torn.calls).toEqual([1, 1, 2]);
    expect(whole.answers).toEqual(torn.answers);
    expect(whole.calls).toEqual(torn.calls);
    expect(whole.read).toBe(false);
    expect(whole.destroyed).toBe(1);
  });
  it("a broken unavailable keeps its hold even without its error text", async () => {
    const whole = await draw({ status: 503, headers: { "retry-after": "20" } }, streamOf("{}"));
    const torn = await draw({ status: 503, headers: { "retry-after": "20" } }, streamOf(null));
    expect(torn.answers).toEqual(wanted(["down", "down", "ok"]));
    expect(torn.calls).toEqual([1, 1, 2]);
    expect(whole.answers).toEqual(torn.answers);
    expect(whole.calls).toEqual(torn.calls);
  });
  it("a broken first ok retries once and succeeds", async () => {
    const drawn = await draw({ status: 200, headers: {} }, streamOf(null));
    expect(drawn.answers).toEqual(wanted(["ok", "ok", "ok"]));
    expect(drawn.calls[0]).toBe(2);
  });
});