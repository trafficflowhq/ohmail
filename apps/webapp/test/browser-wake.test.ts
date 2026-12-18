/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { browserWake } from "../app/browser-wake";
import { sessionFetch } from "@ohmail/app-logic/session/session-truth";
import { serverHello } from "../app/hello";

vi.mock("@ohmail/app-logic/session/session-truth", () => ({ sessionFetch: vi.fn() }));
vi.mock("../app/session-refresh", () => ({ jarMark: () => "current" }));
vi.mock("../app/signed-out-signal", () => ({ listenSignedOut: () => () => {}, readSessionFamily: () => "family" }));
vi.mock("../app/hello", () => ({ serverHello: vi.fn() }));

const peers = new Set<Channel>();
class Channel {
  onmessage?: (event: { data: unknown }) => void;
  constructor() { peers.add(this); }
  postMessage(data: unknown) {
    for (const peer of peers) if (peer !== this) peer.onmessage?.({ data });
  }
  close() { peers.delete(this); }
}

function setup() {
  vi.useFakeTimers();
  vi.stubEnv("NEXT_PUBLIC_API_BASE", "/api");
  vi.stubGlobal("BroadcastChannel", Channel);
  let released = 0;
  let tail = Promise.resolve();
  vi.stubGlobal("navigator", { onLine: true, locks: {
    request(_name: string, opts: LockOptions, fn: () => Promise<void>) {
      tail = tail.then(async () => {
        if (opts.signal?.aborted) return;
        await fn();
        released++;
      });
      return tail;
    },
  } });
  return () => released;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  peers.clear();
});

const flags = { sse: false, syncWait: true, syncWaitShared: true, syncWaitMaxMs: 100_000, staging: false, ai: false, pairing: false };
it("retires the lock and the long header in open tabs on the first ordinary answer", async () => {
  const releases = setup();
  const sent: (string | null)[] = [];
  let rollback!: (res: Response) => void;
  vi.mocked(sessionFetch).mockImplementation(async (_url, init) => {
    sent.push(new Headers(init?.headers).get("x-ohmail-wait-ms"));
    if (sent.length === 1) return Response.json({ seq: "1" }, { headers: { "x-ohmail-wait-ms": "100000", "x-ohmail-wait-shared": "1" } });
    if (sent.length === 2) return new Promise<Response>((resolve) => { rollback = resolve; });
    return sent.length === 3 ? Response.json({ seq: "1" }) : new Promise<Response>(() => {});
  });
  const make = () => browserWake(vi.fn(), flags, "scope", false, () => "scope")!();
  const tabs = [make(), make()];
  try {
    await vi.advanceTimersByTimeAsync(501);
    expect(sent).toEqual(["100000", "100000"]);
    rollback(Response.json({ seq: "1" }));
    await vi.advanceTimersByTimeAsync(1001);
    expect(releases()).toBe(1);
    expect(sent.slice(-2)).toEqual([null, null]);
    expect(tabs.every((tab) => tab.silenceMs === undefined)).toBe(true);
  } finally { tabs.forEach((tab) => tab.close()); }
});

it("rechecks stream sharing on a new ready frame and leaves the lock on rollback", async () => {
  const releases = setup();
  vi.mocked(serverHello).mockResolvedValue({ features: { ...flags, sse: true, syncWaitShared: false } } as Awaited<ReturnType<typeof serverHello>>);
  const source = Object.assign(new EventTarget(), { readyState: 1, close: vi.fn() });
  const wake = browserWake(() => source, { ...flags, sse: true }, "scope", false, () => "scope")!();
  try {
    await vi.advanceTimersByTimeAsync(1);
    source.dispatchEvent(new Event("ready"));
    await vi.advanceTimersByTimeAsync(1);
    expect(releases()).toBe(1);
    expect(source.close).not.toHaveBeenCalled();
  } finally { wake.close(); }
});
