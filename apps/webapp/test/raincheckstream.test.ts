/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { sessionFetch } from "@ohmail/app-logic/session/session-truth";
import { browserWake } from "../app/browser-wake";

vi.mock("@ohmail/app-logic/session/session-truth", () => ({ sessionFetch: vi.fn() }));
vi.mock("../app/session-refresh", () => ({ jarMark: () => "current" }));
vi.mock("../app/signed-out-signal", () => ({
  listenSignedOut: () => () => {},
  readSessionFamily: () => "family",
}));
vi.mock("../app/bootstrap-answer", () => ({ firstReceipt: vi.fn() }));
vi.mock("../app/hello", () => ({ serverHello: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

// A reply cut mid-body must not read as an older server that refuses the wait.
it("keeps the long wait header after a truncated stream reply", async () => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate",
      "clearImmediate", "Date", "performance"],
  });
  vi.stubEnv("NEXT_PUBLIC_API_BASE", "/api");
  const sent: (string | null)[] = [];
  vi.mocked(sessionFetch).mockImplementation(async (_url, init) => {
    sent.push(new Headers(init?.headers).get("x-ohmail-wait-ms"));
    return sent.length === 1
      ? new Response('{"seq":', { headers: { "content-type": "application/json" } })
      : Response.json({ seq: "1" });
  });
  const flags = {
    sse: false, syncWait: true, syncWaitShared: false, syncWaitMaxMs: 100_000,
    staging: false, ai: false, pairing: false,
  };
  const make = browserWake(vi.fn(), flags, "scope", true, () => "scope")!;
  const first = make();
  await vi.advanceTimersByTimeAsync(1);
  expect(first.readyState).toBe(2);
  first.close();
  // Past the single-cut cooldown so the next dial is allowed.
  await vi.advanceTimersByTimeAsync(601_000);
  const second = make();
  await vi.advanceTimersByTimeAsync(1);
  expect(sent).toEqual(["100000", "100000"]);
  second.close();
  const third = make();
  await vi.advanceTimersByTimeAsync(1);
  expect(sent[2]).toBe(null);
  third.close();
});