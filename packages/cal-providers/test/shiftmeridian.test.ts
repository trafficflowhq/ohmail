/**
 * A server that lists the same subscribed collection twice — first without name or zone, then with
 * both — keeps the name and the zone from whichever copy brings them; the first copy's values stay.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeReader } from "../src/caldav/reader.js";
import { bodyOf } from "../src/caldav/ask.js";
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

const response = (href: string, prop: string): string =>
  `<D:response><D:href>${href}</D:href><D:propstat><D:prop>${prop}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
const subscribed = (href: string, name: string | null, zone?: string): string =>
  response(
    href,
    `<D:resourcetype><D:collection/><CS:subscribed/></D:resourcetype>` +
      (name === null ? "" : `<D:displayname>${name}</D:displayname>`) +
      (zone === undefined ? "" : `<C:calendar-timezone-id>${zone}</C:calendar-timezone-id>`),
  );

const answer = (url: string, inner: string) => ({
  arrived: true as const,
  url,
  status: 207,
  header: () => null,
  body: new TextEncoder().encode(bodyOf("D:multistatus", inner)),
  location: null,
  hops: 0,
});

const http: HttpPort = {
  async request(url) {
    const path = new URL(url).pathname;
    if (path === "/who/")
      return answer(
        url,
        response("/who/", "<C:calendar-home-set><D:href>/home/</D:href></C:calendar-home-set>"),
      );
    if (path === "/home/")
      return answer(
        url,
        subscribed("/home/work/", null) +
          subscribed("/home/sport/", "Sport", "Europe/London") +
          subscribed("/home/work/", "Shifts", "Europe/Zurich") +
          subscribed("/home/sport/", "Later", "Europe/Paris"),
      );
    return answer(
      url,
      response(path, "<D:current-user-principal><D:href>/who/</D:href></D:current-user-principal>"),
    );
  },
};

const reader = makeReader({ http, clock: { now: () => 0 }, zones: intlZones() });

describe("a listing that supplies the zone on the second copy", () => {
  it("keeps the zone a later copy of the same collection gives", async () => {
    const result = await reader.listCalendars(connection, signal());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.find((c) => c.name === "Shifts")?.zone).toBe("Europe/Zurich");
  });

  it("keeps two entries in order, each with the first copy's zone, both subscribed and not writable", async () => {
    const result = await reader.listCalendars(connection, signal());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
    expect(result.value.map((c) => c.name)).toEqual(["Shifts", "Sport"]);
    expect(result.value.map((c) => c.zone)).toEqual(["Europe/Zurich", "Europe/London"]);
    expect(result.value.every((c) => c.subscribed === true && c.writable === false)).toBe(true);
  });
});
