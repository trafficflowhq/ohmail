/** A whole report that is locked or timed out must keep the server's own wait, not lose it. */
import { describe, expect, it, vi } from "vitest";
import { ask, type Session } from "../src/caldav/ask.js";

/** A session whose port answers with the one status, asking for ten minutes; no real request. */
function fixture(status: number): Session {
  const http = {
    request: vi.fn(async () => ({
      arrived: true,
      status,
      header: (name: string): string | null => (name === "retry-after" ? "600" : null),
      body: new Uint8Array(),
      location: null,
      url: "fixture",
      hops: 0,
    })),
  };
  return {
    deps: { http, clock: { now: () => 0 }, zones: {} },
    auth: {},
    signal: new AbortController().signal,
    hosts: {},
    locate: null,
  } as unknown as Session;
}

describe("a locked or timed-out report keeps its wait", () => {
  it("reads a locked collection as a pause of the server's own wait", async () => {
    const session = fixture(423);
    expect(await ask(session, "REPORT", "fixture", null, "")).toEqual({
      ok: false,
      status: 423,
      reason: "throttled",
      retryAfterMs: 600_000,
    });
    expect(session.deps.http.request).toHaveBeenCalledTimes(1);
  });

  it("reads a timed-out ask and a too-soon one as unavailable with the wait", async () => {
    for (const status of [408, 425]) {
      const session = fixture(status);
      expect(await ask(session, "REPORT", "fixture", null, "")).toEqual({
        ok: false,
        status,
        reason: "unavailable",
        retryAfterMs: 600_000,
      });
      expect(session.deps.http.request).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps a busy server's answer as a pause", async () => {
    const session = fixture(503);
    expect(await ask(session, "REPORT", "fixture", null, "")).toEqual({
      ok: false,
      status: 503,
      reason: "throttled",
      retryAfterMs: 600_000,
    });
    expect(session.deps.http.request).toHaveBeenCalledTimes(1);
  });
});
