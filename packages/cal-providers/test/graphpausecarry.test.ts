/**
 * An odd server that answers with a timeout status (408, 425) and names a wait of ten minutes: the
 * worker's own retry of an unknown refusal must not lose that wait when the composing program turned
 * the fixes on. No request leaves the process: a request port answers from a small table.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import type { Connection } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";
import { MS_GRAPH_BASE } from "../src/microsoft/graph.js";
import { makeReader } from "../src/microsoft/reader.js";
import { makeExchangeInvitations } from "../src/microsoft/invitation.js";

const CALENDARS = `${MS_GRAPH_BASE}/me/calendars`;
const TRANSLATE = `${MS_GRAPH_BASE}/me/translateExchangeIds`;
const NOW = Date.UTC(2026, 10, 14, 12, 0, 0);
const never = new AbortController().signal;

/** A request port that answers every named request with the one status, empty body, Retry-After of 600 seconds. */
function serving(status: number): HttpPort {
  return {
    async request(url) {
      if (url !== CALENDARS && url !== TRANSLATE) throw new Error(`the test serves nothing at ${url}`);
      return {
        arrived: true,
        status,
        header: (name: string) => (name === "retry-after" ? "600" : null),
        body: new Uint8Array(),
        location: null,
        url,
        hops: 0,
      };
    },
  };
}

const signedIn = (): Connection => ({
  provider: "microsoft",
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: "t1" }) },
  start: null,
});

const depsOf = (status: number, fixes: boolean) => ({
  http: serving(status),
  clock: { now: () => NOW },
  zones: intlZones(),
  graphBase: MS_GRAPH_BASE,
  fixes,
});

describe("a status that is no page but a server's timeout", () => {
  it("keeps the named ten-minute wait as unknown when the fixes are on", async () => {
    for (const status of [408, 425]) {
      const reader = makeReader(depsOf(status, true));
      expect(await reader.listCalendars(signedIn(), never)).toEqual({
        ok: false,
        reason: "unknown",
        retryAfterMs: 600_000,
      });
      const invitations = makeExchangeInvitations(depsOf(status, true));
      expect(await invitations.eventOfItem(signedIn(), "abcdefghijklmnop", never)).toEqual({
        ok: false,
        reason: "unknown",
        retryAfterMs: 600_000,
      });
    }
  });

  it("keeps the earlier decisions with the fixes off", async () => {
    const reader = makeReader(depsOf(408, false));
    expect(await reader.listCalendars(signedIn(), never)).toEqual({
      ok: false,
      reason: "unknown",
      retryAfterMs: null,
    });
    const invitations = makeExchangeInvitations(depsOf(408, false));
    expect(await invitations.eventOfItem(signedIn(), "abcdefghijklmnop", never)).toEqual({
      ok: false,
      reason: "unknown",
      retryAfterMs: null,
    });
    const busyReader = makeReader(depsOf(429, false));
    expect(await busyReader.listCalendars(signedIn(), never)).toEqual({
      ok: false,
      reason: "throttled",
      retryAfterMs: 600_000,
    });
    const busyInvitations = makeExchangeInvitations(depsOf(429, false));
    expect(await busyInvitations.eventOfItem(signedIn(), "abcdefghijklmnop", never)).toEqual({
      ok: false,
      reason: "throttled",
      retryAfterMs: 600_000,
    });
  });
});
