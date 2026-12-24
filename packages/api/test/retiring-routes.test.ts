import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createApp, apiRoutes, RETIRES_ON } from "@trafficflow/api";
import { localRoutes } from "../src/local.js";
import { desktopHostRoutes } from "../src/routes/desktop-host.js";
import { selfHostRoutes } from "../src/routes/self-host.js";
import { SERVER_ONLY_ROUTES } from "../src/wire-routes.js";
import type { Route } from "../src/router.js";
import { makeDeps, seedSession, req, FIXED_NOW } from "./helpers.js";

/**
 * Routes announced to go: the marked ones are the listed ones in every table, every answer of theirs says so in the two
 * standard headers, and nothing else about the answer differs from the same route without the mark.
 */
const name = (r: Route): string => `${r.method} ${r.pattern}`;
const listed = Object.entries(SERVER_ONLY_ROUTES).filter(([, why]) => why === "retiring").map(([route]) => route).sort();
const marked = apiRoutes.filter((r) => r.retires);

const DEPRECATION = `@${RETIRES_ON.announced / 1000}`;
const SUNSET = "Thu, 07 Jan 2027 00:00:00 GMT";
const said = (res: Response) => [res.headers.get("Deprecation"), res.headers.get("Sunset")];

describe("routes announced to go", () => {
  it("are the ones the list names, on every table that mounts them", () => {
    expect(marked.map(name).sort()).toEqual(listed);
    expect(listed).toHaveLength(33);
    for (const table of [selfHostRoutes, localRoutes, desktopHostRoutes]) {
      const mounted = new Set(table.map(name));
      expect(table.filter((r) => r.retires).map(name).sort()).toEqual(listed.filter((r) => mounted.has(r)));
    }
  });

  it("each says so on its answer, and answers as it does without the mark", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const app = createApp(apiRoutes);
    const plain = createApp(apiRoutes.map((r) => ({ ...r, retires: undefined }) as Route));
    for (const route of marked) {
      const path = route.pattern.replace(/:\w+/g, () => randomUUID());
      const ask = () => req(route.method, path, { bearer: s.token, ...(route.method === "GET" ? {} : { body: "{}" }) });
      const [now, before] = [await app.handle(ask(), { ...deps, session: null }), await plain.handle(ask(), { ...deps, session: null })];
      expect(said(now), name(route)).toEqual([DEPRECATION, SUNSET]);
      expect(said(before), name(route)).toEqual([null, null]);
      expect({ status: now.status, body: await now.text() }, name(route)).toEqual({ status: before.status, body: await before.text() });
      expect(now.status, name(route)).toBeLessThan(500);
    }
  });

  it("a write still writes, a refusal says it too, and a route that stays says nothing", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const app = createApp(apiRoutes);
    const ask = (r: Request) => app.handle(r, { ...deps, session: null });
    const made = await ask(req("POST", "/snippets", { bearer: s.token, body: JSON.stringify({ title: "Thanks", body: "Thank you." }) }));
    expect([made.status, ...said(made)]).toEqual([201, DEPRECATION, SUNSET]);
    const list = await ask(req("GET", "/snippets", { bearer: s.token }));
    expect((await list.json() as { items: Array<{ title: string }> }).items.map((x) => x.title)).toEqual(["Thanks"]);
    const refused = await ask(req("GET", "/snippets"));
    expect([refused.status, ...said(refused)]).toEqual([401, DEPRECATION, SUNSET]);
    expect(said(await ask(req("GET", "/tags", { bearer: s.token })))).toEqual([null, null]);
  });
});
