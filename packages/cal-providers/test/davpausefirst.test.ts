/**
 * A page holds one changed meeting and one member the server says to wait for. The wait is kept as
 * it came, before any text is asked for; a member the wait names on a later page stays where it is.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { bodyOf } from "../src/caldav/ask.js";
import { makeReader } from "../src/caldav/reader.js";
import type { Connection } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const signal = (): AbortSignal => new AbortController().signal;
const anyone: Connection["credential"] = {
  kind: "basic",
  user: "reader",
  password: () => ["any", "thing"].join("-"),
};
const connection: Connection = {
  provider: "caldav",
  start: "https://calendar.invalid/",
  established: true,
  credential: anyone,
};

const listing =
  `<D:response><D:href>/work/a.ics</D:href><D:propstat><D:prop><D:getetag>a</D:getetag></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>` +
  `<D:response><D:href>/work/b.ics</D:href><D:status>HTTP/1.1 503 Busy</D:status></D:response>` +
  `<D:sync-token>v2</D:sync-token>`;

const answer = (url: string, status: number, header: (name: string) => string | null) => ({
  arrived: true as const,
  url,
  status,
  header,
  body:
    status === 207
      ? new TextEncoder().encode(bodyOf("D:multistatus", listing))
      : new TextEncoder().encode(""),
  location: null,
  hops: 0,
});

/** One listing that names a ten-minute wait, then a broken answer to every later request. */
const stack = (): { readonly reader: ReturnType<typeof makeReader>; calls: () => number } => {
  let count = 0;
  const http: HttpPort = {
    async request(url) {
      count += 1;
      return count === 1
        ? answer(url, 207, (name) => (name === "retry-after" ? "600" : null))
        : answer(url, 502, () => null);
    },
  };
  return { reader: makeReader({ http, clock: { now: () => 0 }, zones: intlZones() }), calls: () => count };
};

describe("a changed meeting beside a member the server says to wait for", () => {
  it("keeps the wait before any object is asked for", async () => {
    const { reader, calls } = stack();
    const result = await reader.readChanges(
      connection,
      { id: "https://calendar.invalid/work/" },
      null,
      { cursor: null, limit: 10 },
      signal(),
    );
    expect(calls()).toBe(1);
    expect(result).toEqual({ ok: false, reason: "throttled", retryAfterMs: 600_000 });
  });

  it("leaves the wait on its page when the limit puts the member outside it", async () => {
    const { reader, calls } = stack();
    const result = await reader.readChanges(
      connection,
      { id: "https://calendar.invalid/work/" },
      null,
      { cursor: null, limit: 1 },
      signal(),
    );
    expect(calls()).toBe(2);
    expect(result).toEqual({ ok: false, reason: "unavailable", retryAfterMs: null });
  });
});
