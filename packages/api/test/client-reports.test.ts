import { readFileSync } from "node:fs";
import { isReportBatch, reportKeys, reportFields, reportCodes } from "@trafficflow/core/client-reports";
import { expect, it, vi } from "vitest";
import { createApp, apiRoutes } from "@trafficflow/api";
import { makeDeps, req, seedSession } from "./helpers.js";
import { reportLimiter, clientReportRoutes } from "../src/routes/client-reports.js";
import { clientReports, storeClientReport } from "@trafficflow/db/cloud";

const event = { k: "error", c: "TypeError", s: "folder", n: 1 };
const batch = {
  v: 1,
  app: "ohmail",
  surface: "web",
  os: "linux",
  version: "2.1.35",
  lang: "de",
  events: [event],
};
const invalid = [
  ...[
    "message",
    "stack",
    "id",
    "url",
    "address",
    "hash",
    "account",
    "device",
    "session",
    "mailbox",
    "letter",
    "subject",
    "search",
    "folder",
    "event",
  ].flatMap((key) => [
    { ...batch, [key]: "private" },
    { ...batch, events: [event, { ...event, [key]: "private" }] },
  ]),
  ...[
    "x",
    "a".repeat(64),
    ["name", "example.invalid"].join(String.fromCharCode(64)),
    ["https:", "", "example.invalid"].join("/"),
    "1.2.3-extra",
    "1.2.34567890123456",
    "1.2",
    "1.2.3\n",
    1,
  ].map((version) => ({ ...batch, version })),
  ...[
    { n: 0 },
    { n: 51 },
    { n: 1.5 },
    { n: "1" },
    { c: "move" },
    { s: "inbox" },
    { k: "toString" },
    { t: null },
    { t: "slow" },
    { c: "a long message" },
  ].map((bad) => ({ ...batch, events: [{ ...event, ...bad }] })),
  null,
  {},
  [],
  { ...batch, app: "other" },
  { ...batch, lang: "it" },
  { ...batch, os: "browser" },
  { ...batch, surface: "macos" },
  { ...batch, v: 2 },
  { ...batch, events: [] },
  { ...batch, events: Array(21).fill(event) },
];
const path = "/reports/client";
const headers = { "x-ohmail-client": "web/dev" };
const post = (body = JSON.stringify(batch)) => req("POST", path, { body, headers });
function door() {
  const write = vi.fn(async () => true);
  const log = vi.fn();
  const deps = {
    hello: { features: { clientReports: true } },
    session: { accountId: "test", sessionId: "one" },
    now: () => new Date(0),
    logger: { error: log, warn: log, info: log },
    clientReports: write,
  } as any;
  return {
    write,
    log,
    deps,
    call: (request: Request) =>
      clientReportRoutes.find((r) => r.method === "POST")!.handler(request, deps, {}),
  };
}
it.each(["phone/2.1.37", "other/dev", undefined])("refuses reports from %s like disabled reporting", async (client) => {
  const { call, write } = door();
  const request = req("POST", path, {
    headers: client ? { "x-ohmail-client": client } : undefined,
    body: JSON.stringify(batch),
  });
  const response = await call(request);
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: { code: "reports_off", message: "Report unavailable" } });
  expect(write).not.toHaveBeenCalled();
});

it("rejects every malformed batch before consent or storage and emits no log", async () => {
  const { call, write, log, deps } = door();
  const results = [];
  for (const bad of invalid) results.push((await call(post(JSON.stringify(bad)))).status);
  expect(results.filter((s) => s === 400)).toHaveLength(invalid.length);
  expect((await call(post(" ".repeat(2049)))).status).toBe(413);
  deps.hello.features.clientReports = false;
  expect((await call(post())).status).toBe(404);
  expect(write).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
});
it("limits before storage, with a bounded sliding hour and process budget", async () => {
  const limit = reportLimiter();
  for (let i = 0; i < 12; i++) expect(limit.take("one", "s", i * 60000)).toBe(true);
  expect(limit.take("one", "s", 720000)).toBe(false);
  for (let i = 0; i < 48; i++) expect(limit.take("one", String(i), 720000)).toBe(true);
  expect(limit.take("one", "extra", 720000)).toBe(false);
  for (let i = 0; i < 552; i++) expect(limit.take(String(i), "id" + i, 720000)).toBe(true);
  expect(limit.take("last", "last", 720000)).toBe(false);
  for (let i = 0; i < 11000; i++) limit.take(String(i), String(i), 800000 + i * 1000);
  expect(limit.size()).toBe(10000);
  const { call, write, deps } = door();
  deps.session.sessionId = "throttled";
  expect((await call(post())).status).toBe(204);
  expect((await call(post())).status).toBe(429);
  expect(write).toHaveBeenCalledTimes(1);
});
it("requires a current consent, preserves old clients and stores only counts", async () => {
  const { deps, db, clock } = await makeDeps();
  const { token } = await seedSession(db, { now: deps.now() });
  const app = createApp(apiRoutes);
  const send = (method: string, url: string, value?: unknown) =>
    app.handle(req(method, url, { bearer: token, headers, body: JSON.stringify(value) }), { ...deps });
  const settings = "/consent/settings";
  expect(await (await send("GET", "/consent")).json()).not.toHaveProperty("faultReports");
  expect((await send("PATCH", settings, { faultReports: true })).status).toBe(400);
  deps.hello = { features: { clientReports: true } } as any;
  deps.clientReports = storeClientReport;
  const phone = { bearer: token, headers: { "x-ohmail-client": "phone/2.1.37" } };
  const consent = await app.handle(req("GET", "/consent", phone), { ...deps });
  expect(consent.status).toBe(200);
  expect(await consent.json()).not.toHaveProperty("faultReports");
  const choice = req("PATCH", settings, { ...phone, body: JSON.stringify({ faultReports: true }) });
  expect((await app.handle(choice, { ...deps })).status).toBe(400);
  expect((await send("POST", path, batch)).status).toBe(403);
  expect(await db.select().from(clientReports)).toHaveLength(0);
  expect(await (await send("PATCH", settings, { faultReports: true })).json()).toEqual({
    faultReports: true,
    faultReportsAsked: true,
  });
  expect((await send("PATCH", settings, { blockRemoteImages: true })).status).toBe(200);
  expect(await (await send("GET", "/consent")).json()).toMatchObject({
    faultReports: true,
    faultReportsAsked: true,
  });
  clock.advance(60000);
  expect((await send("POST", path, { ...batch, events: [event, event] })).status).toBe(204);
  expect(await db.select().from(clientReports)).toEqual([
    {
      bucket: new Date(Math.floor(+deps.now() / 3600000) * 3600000),
      app: "ohmail",
      surface: "web",
      lang: "de",
      version: "2.1.35",
      os: "linux",
      kind: "error",
      code: "TypeError",
      screen: "folder",
      timing: "",
      count: 2,
    },
  ]);
  await send("PATCH", settings, { faultReports: false });
  expect(await (await send("GET", "/consent")).json()).toMatchObject({
    faultReports: false,
    faultReportsAsked: true,
  });
  clock.advance(60000);
  expect((await send("POST", path, batch)).status).toBe(403);
});

it("does not insert a forbidden batch or a batch before agreement", async () => {
  const { db, deps } = await makeDeps();
  const app = createApp(apiRoutes);
  deps.hello = { features: { clientReports: true } } as any;
  deps.clientReports = storeClientReport;
  for (const [value, expected] of [
    [{ ...batch, message: "private" }, 400],
    [batch, 403],
  ] as const) {
    const { token } = await seedSession(db, { now: deps.now() });
    const result = await app.handle(req("POST", path, { bearer: token, headers, body: JSON.stringify(value) }), {
      ...deps,
    });
    expect.soft(result.status).toBe(expected);
    expect.soft(await db.select().from(clientReports)).toHaveLength(0);
  }
});

it("counts report statements across the route's session and account refusals", async () => {
  const { call, deps } = door();
  let statements = 0;
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          for: () => {
            statements++;
            return [{ agreed: new Date() }];
          },
        }),
      }),
    }),
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => {
          statements++;
        },
      }),
    }),
  };
  deps.db = { transaction: (act: any) => act(tx) };
  deps.clientReports = storeClientReport;
  deps.session.accountId = "budget";
  let time = 0;
  deps.now = () => new Date(time);
  async function check(session: string, status: number) {
    deps.session.sessionId = session;
    statements = 0;
    expect((await call(post())).status).toBe(status);
    expect(statements).toBe(status === 204 ? 2 : 0);
  }
  await check("first", 204);
  await check("first", 429);
  for (let i = 1; i < 12; i++) {
    time += 60000;
    await check("first", 204);
  }
  time += 60000;
  await check("first", 429);
  for (let i = 0; i < 48; i++) await check("extra" + i, 204);
  await check("overflow", 429);
});

it("exposes only the report upload alongside the existing consent routes", () => {
  expect(clientReportRoutes.map(({ method, pattern }) => [method, pattern])).toEqual([
    ["POST", "/reports/client"],
  ]);
});

it("pins every report key and every permitted word", () => {
  expect(reportKeys).toEqual({
    body: ["v", "app", "surface", "os", "version", "lang", "events"],
    event: ["k", "c", "s", "t", "n"],
  });
  expect(reportFields).toEqual({
    app: "ohmail ohcal".split(" "),
    surface: "web desktop ios android".split(" "),
    os: "linux macos windows ios android other".split(" "),
    lang: "en de".split(" "),
    screen:
      "ohbox folder reader composer screener needs_action search calendar_agenda calendar_grid event_form settings onboarding other".split(
        " ",
      ),
    timing: "lt250 lt500 lt1s lt2s lt5s lt10s gte10s".split(" "),
  });
  expect(reportCodes).toEqual({
    start: "cold warm resume".split(" "),
    start_failed: "chunk engine bridge store session unknown".split(" "),
    error:
      "TypeError RangeError SyntaxError ChunkLoadError AbortError QuotaExceededError SecurityError NetworkError Error other".split(
        " ",
      ),
    action_failed:
      "send archive move trash open_letter search pull attach screener_decide draft_save draft_conflict cal_save cal_delete cal_refused settings_save".split(
        " ",
      ),
    stuck:
      "pending_old activity_60s count_mismatch cursor_reset open_timeout switch_timeout outbox_old".split(
        " ",
      ),
    layout: "primary_hidden row_overflow".split(" "),
  });
});

it("accepts only one to four digits in every version component", () => {
  expect(isReportBatch({ ...batch, version: "9999.9999.9999" })).toBe(true);
  for (const version of ["12345.0.0", "0.12345.0", "0.0.12345"])
    expect(isReportBatch({ ...batch, version })).toBe(false);
});

it("matches both database definitions to the closed vocabulary, including each kind's own codes", () => {
  const list = (values: readonly string[]) => "('" + values.join("', '") + "')";
  const { timing, ...fields } = reportFields;
  const expected = {
    ...Object.fromEntries(Object.entries(fields).map(([key, words]) => [key, key + " in " + list(words)])),
    timing: "timing in " + list([...timing, ""]),
    version: "version ~ '^[0-9]{1,4}[.][0-9]{1,4}[.][0-9]{1,4}$'",
    kind: "kind in " + list(Object.keys(reportCodes)),
    code: Object.entries(reportCodes)
      .map(([kind, words]) => "(kind = '" + kind + "' and code in " + list(words) + ")")
      .join(" or "),
    count: "count >= 1",
  };
  function checks(path: string, pattern: RegExp) {
    const sql = readFileSync(new URL(path, import.meta.url), "utf8").replace(/\s+/g, " ");
    return Object.fromEntries(Array.from(sql.matchAll(pattern), ([, key, value]) => [key, value]));
  }
  expect(checks("../../db/src/schema-cloud.ts", /check\("client_reports_([a-z]+)", sql`([^`]+)`\)/g)).toEqual(
    expected,
  );
  expect(
    checks(
      "../../db/drizzle-cloud/0113_client_reports.sql",
      /CONSTRAINT "client_reports_([a-z]+)" CHECK \((.*?)\),(?= CONSTRAINT)/g,
    ),
  ).toEqual(expected);
});
