import { intlZones } from "@ohmail/cal-core";
import { nodeHostResolver } from "@trafficflow/core/net";
import { expect } from "vitest";
import { makeReader, makeWriter } from "../../src/caldav/index.js";
import { namedHostRequest } from "../../src/request/index.js";
import type { Connection } from "../../src/port.js";
import { BENCH_CALENDAR, BENCH_EVENTS, benchResource, toICalendar } from "./bench-events.ts";
import { CalDavTestClient } from "./caldav-test-client.ts";
import type { Night } from "./night.ts";

export function client(n: Night) {
  const a = n.accounts;
  const local = n.profile === "caldav";
  return new CalDavTestClient({
    baseUrl: local ? a.OHCAL_CALDAV_BENCH_URL.reveal() : "https://caldav.icloud.com/",
    user: local ? a.OHCAL_CALDAV_BENCH_USER : a.ICLOUD_APPLE_ID,
    password: local ? a.OHCAL_CALDAV_BENCH_PASSWORD : a.ICLOUD_APP_PASSWORD,
    fetch: n.stop.fetch,
  });
}

export async function collections(n: Night, c: CalDavTestClient, names: string[]) {
  const d = await c.discover();
  expect(d.status === 207 && !!d.home).toBe(true);
  const slug = (mark: string, i: number) => "pottery-" + mark + "-" + i;
  const mark = await n.ledger.begin(async (old) => {
    for (const i of names.keys()) {
      const href = new URL(slug(old, i) + "/", d.home).href;
      const r = await c.delete(href);
      expect([200, 204, 404, 410]).toContain(r.status);
    }
    const left = await c.collections(d.home);
    expect(left.status).toBe(207);
    expect(
      left.collections.some((x) => names.some((_, i) => x.href === new URL(slug(old, i) + "/", d.home).href)),
    ).toBe(false);
    if (n.profile === "caldav") expect(left.collections.filter((x) => x.isCalendar).length).toBe(0);
  });
  const urls = [];
  for (const [i, name] of names.entries()) {
    const made = await c.makeCalendar(d.home, slug(mark, i), name);
    expect(made.status).toBe(201);
    urls.push(made.href);
  }
  return urls;
}

export async function openDav(n: Night, writing = false) {
  const local = n.profile === "caldav";
  const a = n.accounts;
  let start = local ? a.OHCAL_CALDAV_BENCH_URL.reveal() : "caldav.icloud.com";
  let user = (local ? a.OHCAL_CALDAV_BENCH_USER : a.ICLOUD_APPLE_ID).reveal();
  let password = (local ? a.OHCAL_CALDAV_BENCH_PASSWORD : a.ICLOUD_APP_PASSWORD).reveal().replaceAll(" ", "");
  const names = writing ? [BENCH_CALENDAR, "Pottery annex"] : [BENCH_CALENDAR];
  if (n.fixture) {
    const { startCalDavStandIn } = await import("../caldav-stand-in.ts");
    const dav = await startCalDavStandIn({ deadTokenStatus: 409 });
    n.close = () => dav.close();
    start = "http://127.0.0.1:" + dav.port + dav.paths.start;
    user = dav.options.user;
    password = dav.options.password;
    for (const [i, name] of names.entries())
      dav.addCalendar("kiln" + i, { name, privileges: ["read", "write", "write-content", "bind", "unbind"] });
    for (const e of BENCH_EVENTS) dav.put("kiln0", benchResource(e.key), toICalendar(e));
  } else if (local) {
    const c = client(n);
    const [base] = await collections(n, c, names);
    for (const e of BENCH_EVENTS)
      expect(
        (await c.put(new URL(benchResource(e.key), base).href, toICalendar(e), { onlyIfNew: true })).status,
      ).toBe(201);
  }
  const connection: Connection = {
    provider: "caldav",
    start,
    credential: { kind: "basic", user, password: () => password },
  };
  const port = namedHostRequest({
    writes: writing,
    resolver: nodeHostResolver,
    policy: { kind: local || n.fixture ? "own-network" : "cloud" },
  });
  const deps = { http: n.stop.port(port), clock: { now: () => Date.now() }, zones: intlZones() };
  const reader = makeReader(deps);
  const signal = AbortSignal.timeout(150_000);
  expect((await reader.checkSignIn(connection, signal)).ok).toBe(true);
  const listed = await reader.listCalendars(connection, signal);
  if (!listed.ok) throw Error("calendar list refused");
  const ids = names.map((name) => {
    const found = listed.value.filter((c) => c.name === name);
    expect(found.length).toBe(1);
    expect(found[0].writable).toBe(true);
    return found[0];
  });
  return { connection, reader, writer: makeWriter(deps), ids, signal, port, deps };
}
