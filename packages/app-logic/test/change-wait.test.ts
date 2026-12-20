import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { changeWait, phoneChangeWait, waitPolicy } from "../src/session/change-wait.js";

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "setImmediate",
      "clearImmediate",
      "Date",
      "performance",
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

it("uses one foreground wait at a time, ignores a quiet reply and stops on close", async () => {
  const seen: string[] = [];
  let last: AbortSignal | null | undefined;
  const stream = changeWait(async (_path: string, init: RequestInit) => {
    seen.push(new Headers(init.headers).get("x-ohmail-wait")!);
    last = init.signal;
    if (seen.length > 3) return new Promise<Response>(() => {});
    return Response.json({ seq: seen.length === 3 ? "7" : "6" });
  });
  const opened = vi.fn();
  const sync = vi.fn();
  stream.addEventListener("open", opened);
  stream.addEventListener("sync", sync);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(seen).toEqual(["start", "6", "6", "7"]);
  expect(opened).toHaveBeenCalledOnce();
  expect(sync).toHaveBeenCalledOnce();
  stream.close();
  expect(last?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(90_000);
  expect(seen).toHaveLength(4);
});

it("hands a refusal back to the scheduler without retrying on its own", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 429 }));
  const stream = changeWait(fetch);
  const failed = vi.fn();
  stream.addEventListener("error", failed);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(stream.readyState).toBe(2);
  expect(failed).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
});

it("drops the deadline on close even if the transport ignores abort", async () => {
  const stream = changeWait(() => new Promise<Response>(() => {}));
  await vi.advanceTimersByTimeAsync(1);
  stream.close();
  expect(vi.getTimerCount()).toBe(0);
});

it("asks a phone host without waits only once per session", async () => {
  const send = vi.fn(async () => Response.json({ features: {} }));
  const make = phoneChangeWait(send);
  const stream = make();
  await vi.advanceTimersByTimeAsync(1);
  expect(stream?.readyState).toBe(2);
  expect(make()).toBeNull();
  expect(send).toHaveBeenCalledOnce();
});

it("groups continuous history updates without delaying the first changes", async () => {
  let reads = 0;
  const send = async () => Response.json({ seq: String(++reads) });
  const stream = changeWait(send);
  const sync = vi.fn();
  stream.addEventListener("sync", sync);
  try {
    await vi.advanceTimersByTimeAsync(1_600);
    expect(sync).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(58_400);
    expect(reads).toBeLessThanOrEqual(20);
    expect(sync.mock.calls.length).toBeGreaterThanOrEqual(10);
  } finally {
    stream.close();
  }
});

it("negotiates only a browser hold and opens once even with a receipt", async () => {
  const sent: (string | null)[] = [];
  const send = async (_: string, init: RequestInit) => {
    sent.push(new Headers(init.headers).get("x-ohmail-wait-ms"));
    return Response.json({ seq: "7" });
  };
  changeWait(send).close();
  const wake = changeWait(send, undefined, false, "6", { holdMs: 100_000, receivedAt: Date.now() - 5000 });
  const events: string[] = [];
  for (const event of ["open", "ready", "sync"] as const)
    wake.addEventListener(event, () => events.push(event));
  await vi.advanceTimersByTimeAsync(1);
  expect(sent).toEqual([null, "100000"]);
  expect(wake.silenceMs).toBe(108_000);
  expect(events).toEqual(["open", "ready", "sync"]);
  wake.close();
});

it("accepts an early reply, cools down after one cut and disables long waits after two", async () => {
  const seen: (string | null)[] = [];
  const options = { holdMs: 100_000, policy: waitPolicy() };
  const dial = async (answer: () => Promise<Response>) => {
    const wake = changeWait(
      async (_, init) => {
        seen.push(new Headers(init.headers).get("x-ohmail-wait-ms"));
        return answer();
      },
      undefined,
      false,
      "7",
      options,
    );
    await vi.advanceTimersByTimeAsync(1);
    wake.close();
  };
  const good = async () => Response.json({ seq: "7" });
  await dial(good);
  await dial(async () => {
    throw new Error("cut");
  });
  await dial(good);
  await vi.advanceTimersByTimeAsync(600_000);
  await dial(good);
  await dial(async () => Response.json({ seq: "bad" }));
  await vi.advanceTimersByTimeAsync(600_000);
  await dial(good);
  expect(seen).toEqual(["100000", "100000", null, "100000", "100000", null]);
});

it("counts a deadline as a cut and leaves refusals to the scheduler", async () => {
  const options = { holdMs: 55_000, policy: waitPolicy() };
  const seen: (string | null)[] = [];
  for (const status of [204, 429, 503, 401, 0, 204]) {
    const wake = changeWait(
      async (_, init) => {
        seen.push(new Headers(init.headers).get("x-ohmail-wait-ms"));
        return status ? new Response(null, { status }) : new Promise<Response>(() => {});
      },
      undefined,
      false,
      "7",
      options,
    );
    await vi.advanceTimersByTimeAsync(63_000);
    expect(wake.readyState).toBe(2);
  }
  expect(seen).toEqual(["55000", "55000", "55000", "55000", "55000", null]);
});

it("renews a timed-out credential before the next wait and keeps the hold", async () => {
  const renew = vi.fn(async () => true);
  const seen: number[] = [];
  const wake = changeWait(
    async (_, init) => {
      if (new Headers(init.headers).has("x-ohmail-wait-ms")) seen.push(renew.mock.calls.length);
      if (seen.length > 1) return new Promise<Response>(() => {});
      return Response.json({ seq: "7" }, { headers: { "x-ohmail-wait-renew": "1" } });
    },
    undefined,
    false,
    "7",
    { holdMs: 100_000, renew, policy: waitPolicy() },
  );
  await vi.advanceTimersByTimeAsync(1000);
  expect(seen).toEqual([0, 1]);
  wake.close();
});

it.each(["offline", "overrun"])("ignores a transport cut after an %s interval", async (cause) => {
  const policy = waitPolicy();
  let reject!: (error: Error) => void;
  const wait = changeWait(
    () =>
      new Promise<Response>((_, fail) => {
        reject = fail;
      }),
    undefined,
    false,
    "7",
    { holdMs: 55_000, policy, online: () => cause !== "offline" },
  );
  if (cause === "overrun") vi.setSystemTime(Date.now() + 120_000);
  reject(new Error("interrupted"));
  await vi.advanceTimersByTimeAsync(1);
  expect(wait.readyState).toBe(2);
  expect(policy.allowed()).toBe(true);
});

it("forgives one cut after six uninterrupted long holds", async () => {
  const policy = waitPolicy();
  policy.cut();
  await vi.advanceTimersByTimeAsync(600_000);
  let requests = 0;
  const wait = changeWait(
    async () => {
      if (++requests === 7) throw new Error("cut");
      await new Promise((resolve) => setTimeout(resolve, 55_000));
      return Response.json({ seq: "7" });
    },
    undefined,
    false,
    "7",
    { holdMs: 55_000, policy },
  );
  await vi.advanceTimersByTimeAsync(334_000);
  expect(wait.readyState).toBe(2);
  expect(policy.allowed()).toBe(false);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(policy.allowed()).toBe(true);
});

it("keeps the actual short deadline until the next dial crosses the cooldown", async () => {
  const policy = waitPolicy();
  policy.cut();
  await vi.advanceTimersByTimeAsync(599_900);
  let reads = 0;
  const wait = changeWait(
    async () => (++reads === 1 ? Response.json({ seq: "7" }) : new Promise<Response>(() => {})),
    undefined,
    false,
    "7",
    { holdMs: 100_000, policy },
  );
  await vi.advanceTimersByTimeAsync(200);
  expect(wait.silenceMs).toBeUndefined();
  await vi.advanceTimersByTimeAsync(400);
  expect(wait.silenceMs).toBe(108_000);
  wait.close();
});

it.each([429, 503, 0])(
  "opens on a fresh receipt without a drain and closes on refusal or silence (%i)",
  async (status) => {
    const events: string[] = [];
    let after: string | null = null;
    const wake = changeWait(
      async (_, init) => {
        after = new Headers(init.headers).get("x-ohmail-wait");
        return status ? new Response(null, { status }) : new Promise<Response>(() => {});
      },
      undefined,
      false,
      "17",
      { receivedAt: Date.now() },
    );
    for (const name of ["ready", "open", "error"]) wake.addEventListener(name, () => events.push(name));
    expect(after).toBe("17");
    expect(wake.readyState).toBe(1);
    await vi.advanceTimersByTimeAsync(30_001);
    expect(events).toEqual(["ready", "error"]);
    expect(wake.readyState).toBe(2);
  },
);
it("reports a changed head on a receipt without opening twice", async () => {
  const events: string[] = [];
  const wake = changeWait(async () => Response.json({ seq: "18" }), undefined, false, "17", {
    receivedAt: Date.now(),
  });
  for (const name of ["ready", "open", "sync"]) wake.addEventListener(name, () => events.push(name));
  await vi.advanceTimersByTimeAsync(0);
  expect(events).toEqual(["ready", "sync"]);
  wake.close();
});

it("sends an undated receipt but waits for proof before opening", async () => {
  let header: string | null = null;
  const wake = changeWait(
    async (_, init) => {
      header = new Headers(init.headers).get("x-ohmail-wait");
      return Response.json({ seq: "17" });
    },
    undefined,
    false,
    "17",
  );
  const events: string[] = [];
  for (const name of ["ready", "open", "sync", "ping"]) wake.addEventListener(name, () => events.push(name));
  try {
    expect(header).toBe("17");
    expect(wake.readyState).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(events).toEqual(["open", "ready"]);
  } finally {
    wake.close();
  }
});

it.each([30_000, -30_000])("ignores a broken long wait after a wall clock shift of %i ms", async (shift) => {
  const policy = waitPolicy();
  const wait = changeWait(
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      vi.setSystemTime(Date.now() + shift);
      throw new Error("network changed");
    },
    undefined,
    false,
    "7",
    { holdMs: 100_000, policy, online: () => true },
  );
  await vi.advanceTimersByTimeAsync(5001);
  expect(wait.readyState).toBe(2);
  expect(policy.allowed()).toBe(true);
});

it("measures the long wait cooldown independently of the wall clock", async () => {
  const policy = waitPolicy();
  policy.cut();
  vi.setSystemTime(Date.now() + 700_000);
  expect(policy.allowed()).toBe(false);
  vi.setSystemTime(Date.now() - 900_000);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(policy.allowed()).toBe(true);
});
