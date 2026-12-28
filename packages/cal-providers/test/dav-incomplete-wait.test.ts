/**
 * A multiget leaves a member out and answers with a wait: the wait the answer names is kept even
 * when the missing member comes first, and an answer with no wait stays unavailable.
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
  `<D:response><D:href>/work/b.ics</D:href><D:propstat><D:prop><D:getetag>b</D:getetag></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>` +
  `<D:sync-token>v2</D:sync-token>`;

/** A multiget answer holding the named members as busy, and nothing for the rest. */
const multiget = (held: readonly string[]): string =>
  held
    .map(
      (name) =>
        `<D:response><D:href>/work/${name}.ics</D:href><D:status>HTTP/1.1 503 Busy</D:status></D:response>`,
    )
    .join("");

/** A listing of two members, then one multiget answer holding `held` and a ten-minute wait when asked. */
const stack = (held: readonly string[], waiting: boolean) => {
  let count = 0;
  const http: HttpPort = {
    async request(url) {
      count += 1;
      const wait = count === 2 && waiting;
      return {
        arrived: true as const,
        url,
        status: 207,
        header: (name: string) => (wait && name === "retry-after" ? "600" : null),
        body: new TextEncoder().encode(bodyOf("D:multistatus", count === 1 ? listing : multiget(held))),
        location: null,
        hops: 0,
      };
    },
  };
  return { reader: makeReader({ http, clock: { now: () => 0 }, zones: intlZones() }), calls: () => count };
};

describe("a multiget that leaves a member out beside one the server says to wait for", () => {
  it("keeps the wait when the missing member comes first", async () => {
    const { reader, calls } = stack(["b"], true);
    const result = await reader.readChanges(
      connection,
      { id: "https://calendar.invalid/work/" },
      null,
      { cursor: null, limit: 10 },
      signal(),
    );
    expect(calls()).toBe(2);
    expect(result).toEqual({ ok: false, reason: "throttled", retryAfterMs: 600_000 });
  });

  it("keeps the wait on the member the answer holds when the other is missing", async () => {
    const { reader, calls } = stack(["a"], true);
    const result = await reader.readChanges(
      connection,
      { id: "https://calendar.invalid/work/" },
      null,
      { cursor: null, limit: 10 },
      signal(),
    );
    expect(calls()).toBe(2);
    expect(result).toEqual({ ok: false, reason: "throttled", retryAfterMs: 600_000 });
  });

  it("stays unavailable when the multiget is empty and no wait is named", async () => {
    const { reader, calls } = stack([], false);
    const result = await reader.readChanges(
      connection,
      { id: "https://calendar.invalid/work/" },
      null,
      { cursor: null, limit: 10 },
      signal(),
    );
    expect(calls()).toBe(2);
    expect(result).toEqual({ ok: false, reason: "unavailable", retryAfterMs: null });
  });
});
