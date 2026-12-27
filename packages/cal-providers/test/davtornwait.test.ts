/** A report cut off inside its first response must keep the server's wait for the refusal it earns. */
import { describe, expect, it, vi } from "vitest";
import { ask, type Session } from "../src/caldav/ask.js";

/** A session whose port answers a cut-off multistatus; the wait header is there unless said otherwise. */
function fixture(header: string | null): Session {
  const http = {
    request: vi.fn(async () => ({
      arrived: true,
      status: 207,
      header: (name: string): string | null => (name === "retry-after" ? header : null),
      body: new TextEncoder().encode('<D:multistatus xmlns:D="DAV:"><D:response>'),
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

describe("a torn-off report keeps its wait", () => {
  it("reads a cut-off first response as unreadable with the server's wait", async () => {
    const session = fixture("600");
    expect(await ask(session, "REPORT", "fixture", null, "")).toEqual({
      ok: false,
      status: 207,
      reason: "unreadable",
      retryAfterMs: 600_000,
    });
    expect(session.deps.http.request).toHaveBeenCalledTimes(1);
  });

  it("keeps the same refusal with no wait when the server names none", async () => {
    const session = fixture(null);
    expect(await ask(session, "REPORT", "fixture", null, "")).toEqual({
      ok: false,
      status: 207,
      reason: "unreadable",
      retryAfterMs: null,
    });
    expect(session.deps.http.request).toHaveBeenCalledTimes(1);
  });
});
