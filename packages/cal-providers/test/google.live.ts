import { intlZones, type CalEvent } from "@ohmail/cal-core";
import { nodeHostResolver } from "@trafficflow/core/net";
import { expect } from "vitest";
import { googleBearer, makeReader } from "../src/google/index.js";
import { GOOGLE_HOSTS } from "../src/google/hosts.js";
import { fixedHostRequest, type HttpPort } from "../src/request/index.js";
import type { ChangeToken, Connection } from "../src/port.js";
import { Secret } from "../src/secret.js";
import { suite } from "./support/night.ts";
import { recorded } from "./support/recorded-http.ts";

/** The planted set's names, as the bench's builder wrote them down. */
const PLANTED = ["Glaze firing", "Catalogue proofs", "Wheel class", "Market day", "Stall planning call"];
const SERIES = "Wheel class";
const MAX_PAGES = 40;

const answers: HttpPort = {
  async request(url) {
    const u = new URL(url);
    if (u.pathname === "/token") return recorded(url, { access_token: "invented", expires_in: 3600 });
    if (u.pathname.endsWith("/calendarList")) {
      const data = (await import("./support/fixtures/google/calendar-list-writable.json")).default.response
        .body;
      return recorded(url, {
        items: [
          { ...data.items[0], primary: true, id: data.items[0].summary },
          { id: "public", accessRole: "reader" },
        ],
      });
    }
    if (!u.pathname.endsWith("/events")) throw Error();
    return recorded(
      url,
      u.searchParams.has("syncToken")
        ? { items: [], nextSyncToken: "again" }
        : (await import("./support/fixtures/google/events-list-marked.json")).default.response.body,
    );
  },
};
export const google = suite("google", (n) => {
  const { accounts } = n;
  const clock = { now: () => Date.now() };
  const http = n.stop.port(
    n.fixture
      ? answers
      : fixedHostRequest(GOOGLE_HOSTS, {
          resolver: nodeHostResolver,
          policy: { kind: "cloud" },
          writes: false,
        }),
  );
  const reader = makeReader({ http, clock, zones: intlZones() });
  const signIn = {
    client: {
      id: n.fixture ? "invented" : accounts.GOOGLE_OAUTH_CLIENT_ID.reveal(),
      secret: new Secret(n.fixture ? "invented" : accounts.GOOGLE_OAUTH_CLIENT_SECRET.reveal()),
    },
    refreshToken: new Secret(n.fixture ? "invented" : accounts.GOOGLE_TEST_REFRESH_TOKEN.reveal()),
  };
  // Any page can need a fresh grant after the initial sign-in.
  const bearer = googleBearer({ http, clock }, signIn);
  if (bearer.kind !== "bearer") throw Error("unexpected Google credential");
  const connection: Connection = {
    provider: "google",
    credential: {
      kind: "bearer",
      async accessToken(signal) {
        const access = await bearer.accessToken(signal);
        if (!access.ok) {
          if (access.reason === "consent_needed") n.stop.googleConsentEnded();
          else if (access.reason === "sign_in_refused") n.stop.reason = "refused";
        }
        return access;
      },
    },
    start: null,
  };
  const signal = AbortSignal.timeout(150_000);
  let calendar: { id: string };
  return {
    "sign-in and calendar list": async () => {
      const who = await reader.checkSignIn(connection, signal);
      expect(
        who.ok &&
          !!who.value.principal &&
          (n.fixture || accounts.GOOGLE_TEST_ACCOUNT.is(who.value.principal)),
      ).toBe(true);
      const listed = await reader.listCalendars(connection, signal);
      expect(listed.ok).toBe(true);
      if (!listed.ok) throw Error();
      const writable = listed.value.filter((c) => c.writable);
      expect([listed.value.length, writable.length]).toEqual([2, 1]);
      calendar = { id: writable[0].id };
    },
    "planted series and delta": async () => {
      const events: CalEvent[] = [];
      let pages = 0,
        left = 0;
      let cursor: string | null = null;
      let token: ChangeToken | null = null;
      let whole = true;
      for (;;) {
        const answer = await reader.readChanges(
          connection,
          calendar,
          null,
          { limit: 250, cursor, window: null },
          signal,
        );
        expect(answer.ok).toBe(true);
        if (!answer.ok) return;
        pages++;
        whole &&= answer.value.mode === "whole";
        left += answer.value.left.length;
        for (const item of answer.value.items) {
          if (item.kind === "upsert") events.push(item.event);
        }
        if (answer.value.cursor.kind === "end") {
          token = answer.value.cursor.token;
          break;
        }
        cursor = answer.value.cursor.value;
        expect(pages).toBeLessThan(MAX_PAGES);
      }

      const own = events.filter((event) => event.recurrenceId === null);
      const planted = PLANTED.map((name) => own.filter((event) => event.summary === name).length);
      const series = own.filter((event) => event.summary === SERIES);
      const changedDays = events.filter(
        (event) =>
          event.recurrenceId !== null && event.uid !== null && series.some((s) => s.uid === event.uid),
      ).length;
      const counts = {
        planted: planted.filter((n) => n === 1).length,
        changedDays,
        seriesWithOneRule: series.filter((s) => s.rules.length === 1 && s.rules[0]!.rule !== null).length,
        left,
        whole,
        tokenKept: token !== null,
      };
      expect(counts).toEqual({
        planted: 5,
        changedDays: 1,
        seriesWithOneRule: 1,
        left: 0,
        whole: true,
        tokenKept: true,
      });

      const again = await reader.readChanges(
        connection,
        calendar,
        token,
        { limit: 250, cursor: null, window: null },
        signal,
      );
      expect(again.ok && again.value.mode).toBe("delta");
    },
  };
});
