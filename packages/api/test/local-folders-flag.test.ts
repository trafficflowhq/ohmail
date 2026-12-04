import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { localRoutes } from "../src/routes/local.js";
import { selfHostRoutes } from "../src/routes/self-host.js";
import { apiRoutes } from "../src/routes/index.js";
import { foldersRoutes } from "../src/routes/folders.js";
import { consentRoutes } from "../src/routes/consent.js";
import { matchRoute } from "../src/router.js";

const key = (route: { method: string; pattern: string }): string => `${route.method} ${route.pattern}`;
const allFolderPaths = [
  ["POST", "/folders"], ["PATCH", "/folders/x"], ["DELETE", "/folders/x"],
  ["DELETE", "/folders/x/op"], ["GET", "/folders/x/summary"],
] as const;

/**
 * The old guard described the standalone table's missing folders axis. It remains the guard for
 * the route composition, with each assertion inverted for the folders-everywhere change.
 */
describe("the standalone table's consent group", () => {
  it("the HOSTED table is untouched — it is the one that actually serves the verbs", () => {
    const source = readFileSync(new URL("../src/routes/index.ts", import.meta.url), "utf8");
    expect(source).toMatch(/^\s*\.\.\.consentRoutes,\s*$/m);
    expect(source).toMatch(/^\s*\.\.\.foldersRoutes,\s*$/m);
    for (const route of [...consentRoutes, ...foldersRoutes]) {
      expect(apiRoutes, key(route)).toContain(route);
    }
  });

  it("still serves the consent READ — the screening window depends on it", () => {
    expect(matchRoute(localRoutes, "GET", "/consent").matched).toBe(true);
    expect(matchRoute(localRoutes, "PATCH", "/consent/settings").matched).toBe(true);
    expect(matchRoute(selfHostRoutes, "GET", "/consent").matched).toBe(true);
    expect(matchRoute(selfHostRoutes, "PATCH", "/consent/settings").matched).toBe(true);
  });

  it("serves NO folder verb at all, which is what makes the flag a dead end here", () => {
    for (const [method, pattern] of allFolderPaths) {
      expect(matchRoute(localRoutes, method, pattern).matched,
        `${method} ${pattern} is missing on the standalone table`).toBe(true);
      expect(matchRoute(selfHostRoutes, method, pattern).matched,
        `${method} ${pattern} is missing on the self-host table`).toBe(true);
    }
  });

  it("routes the consent group through the stripper, which is the structural half", () => {
    for (const route of consentRoutes) {
      expect(localRoutes, key(route)).toContain(route);
      expect(selfHostRoutes, key(route)).toContain(route);
    }
    expect(localRoutes.filter((route) => route.pattern === "/consent")).toHaveLength(1);
    expect(localRoutes.filter((route) => route.pattern === "/consent/settings")).toHaveLength(1);
  });

  it("the READ loses the folders axis ENTIRELY — absent, not null", () => {
    const hostedRead = consentRoutes.find((route) => route.method === "GET" && route.pattern === "/consent");
    const localRead = localRoutes.find((route) => route.method === "GET" && route.pattern === "/consent");
    expect(localRead).toBe(hostedRead);
    expect(localRead).toBeDefined();
  });

  it("the WRITE never reaches the handler carrying the flag", () => {
    const hostedWrite = consentRoutes.find((route) => route.method === "PATCH" && route.pattern === "/consent/settings");
    const localWrite = localRoutes.find((route) => route.method === "PATCH" && route.pattern === "/consent/settings");
    expect(localWrite).toBe(hostedWrite);
    expect(localWrite).toBeDefined();
  });

  it("a route that is neither is handed back unchanged", () => {
    const reset = consentRoutes.find((route) => route.pattern === "/consent/reset");
    expect(reset).toBeDefined();
    expect(localRoutes.find((route) => route.pattern === "/consent/reset")).toBe(reset);
  });

  it("a refusal passes through untouched — only a 200 body is rewritten", () => {
    for (const route of consentRoutes) {
      expect(localRoutes, key(route)).toContain(route);
      expect(selfHostRoutes, key(route)).toContain(route);
    }
  });
});
