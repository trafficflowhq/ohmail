import { describe, expect, it, vi } from "vitest";
import { makePlaceSuggester, readPlaceQuestion } from "../src/calendar/places.js";
import { loopback } from "./_place-box.js";

type StubStream = { destroy: ReturnType<typeof vi.fn> } & AsyncIterable<unknown>;
type Reply = { status: number; headers: Record<string, string>; stream: StubStream };

const stub = vi.hoisted(() => ({ request: undefined as undefined | (() => Promise<Reply>) }));
vi.mock("@trafficflow/core/net", () => ({
  pinnedHttpRequest: () => stub.request!(),
  resolvePinUnchecked: async () => ["127.0.0.1"],
  privateNetworkPin: async () => ["127.0.0.1"],
}));
function replyOf(status: number, headers: Record<string, string> = {}): Reply {
  return {
    status,
    headers,
    stream: {
      destroy: vi.fn(),
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify({ features: [] }));
      },
    },
  };
}

// One question already in flight, a second asker waiting, and a clock only the test moves.
async function scenario() {
  let elapsed = 0;
  let asked = 0;
  let respond: () => Promise<Reply> = async () => replyOf(200);
  let started!: () => void;
  const inFlight = new Promise<void>((resolve) => { started = resolve; });
  let settleFirst!: (r: Reply) => void;
  let failFirst!: (e: Error) => void;
  const first = new Promise<Reply>((resolve, reject) => { settleFirst = resolve; failFirst = reject; });
  stub.request = async () => {
    asked += 1;
    if (asked === 1) {
      started();
      return first;
    }
    return respond();
  };
  const suggester = makePlaceSuggester(
    { address: { origin: "https://example.invalid", transport: "https" }, token: null },
    { resolver: loopback, now: () => elapsed },
  );
  const question = readPlaceQuestion({ text: "basel" });
  const firstAsk = suggester.suggest("acct-asker-one", question);
  await inFlight;
  return {
    ask: (account: string) => suggester.suggest(account, question),
    replyWith: (fn: () => Promise<Reply>) => { respond = fn; },
    settleFirst: (r: Reply) => settleFirst(r),
    failFirst: (e: Error) => failFirst(e),
    move: (ms: number) => { elapsed = ms; },
    calls: () => asked,
    first: () => firstAsk,
  };
}
describe("a late failure during another asker's pause", () => {
  it("a late server error keeps the pause and does not spend a call on it", async () => {
    const s = await scenario();
    s.replyWith(async () => replyOf(429, { "retry-after": "20" }));
    const busy = await s.ask("acct-asker-two");
    expect(busy.state).toBe("busy");
    s.replyWith(async () => replyOf(200));
    s.settleFirst(replyOf(500));
    const late = await s.first();
    expect(late.state).toBe("busy");
    expect(s.calls()).toBe(2);
    s.move(20000);
    const after = await s.ask("acct-asker-one");
    expect(after.state).toBe("ok");
    expect(s.calls()).toBe(3);
  });
  it("a late broken connection keeps the pause the same way", async () => {
    const s = await scenario();
    s.replyWith(async () => replyOf(429, { "retry-after": "20" }));
    const busy = await s.ask("acct-asker-two");
    expect(busy.state).toBe("busy");
    s.replyWith(async () => replyOf(200));
    s.failFirst(new Error("the link broke"));
    const late = await s.first();
    expect(late.state).toBe("busy");
    expect(s.calls()).toBe(2);
    s.move(20000);
    const after = await s.ask("acct-asker-one");
    expect(after.state).toBe("ok");
    expect(s.calls()).toBe(3);
  });
  it("with no pause before it, a server error still retries once", async () => {
    const s = await scenario();
    s.settleFirst(replyOf(500));
    const answer = await s.first();
    expect(answer.state).toBe("ok");
    expect(s.calls()).toBe(2);
  });
});