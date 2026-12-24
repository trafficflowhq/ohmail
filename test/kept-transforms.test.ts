// @services: none — a vite server inside the test process transforms the fixture modules; nothing is dialed
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createViteServer, type Vite } from "vitest/node";
import { keptTransforms } from "./support/kept-transforms";

/**
 * A KEPT MODULE IS NEVER A STALE ONE. Each case changes one thing that decides what vite makes of a module, and
 * asks a new server, as the next test run does: `made` counts how often vite itself worked.
 */
const scratch = mkdtempSync(join(tmpdir(), "ohmail-kept-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let root = "";
let round = 0;
const write = (name: string, text: string) => {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
};

type Meanwhile = { before?: () => void; after?: () => void }; // what a person does just before and just after vite reads the file
async function ask(
  over: Vite.InlineConfig = {}, ssr = true, { before, after }: Meanwhile = {},
): Promise<{ code: string; made: number; known: boolean }> {
  let made = 0;
  const count = {
    name: "count",
    load: (id: string) => { if (id.endsWith("/a.ts")) before?.(); return null; },
    transform: (_: string, id: string) => { if (id.endsWith("/a.ts")) { made += 1; after?.(); } return null; },
  };
  const server = await createViteServer({
    root, configFile: join(root, "vite.config.mjs"), logLevel: "silent", appType: "custom", optimizeDeps: { noDiscovery: true },
    css: { postcss: {} }, // otherwise vite goes on looking for its settings in the manifest a case is writing
    server: { middlewareMode: true, watch: null, hmr: false, ws: false }, ...over,
    plugins: [count, keptTransforms(true)],
  });
  try {
    const first = (await server.transformRequest("/src/a.ts", { ssr }))!;
    const code = ssr ? first.code : (await server.ssrTransform(first.code, first.map as never, "/src/a.ts"))!.code;
    return { code, made, known: server.moduleGraph.getModuleById(join(root, "src/a.ts")) !== undefined };
  } finally {
    await server.close();
  }
}

beforeEach(async () => {
  root = join(scratch, `tree-${(round += 1)}`);
  write("package.json", '{ "name": "tree", "type": "module" }');
  write("vite.config.mjs", "export default {};");
  write("src/a.ts", 'import { b } from "./b";\nexport const a: number = b + 1;\n');
  write("src/b/index.ts", "export const b = 1;\n");
  mkdirSync(join(root, "node_modules"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  expect((await ask()).made).toBe(1);
  expect(await ask(), "the second run has it already").toMatchObject({ made: 0, known: true, code: expect.stringContaining("/src/b/index.ts") });
});

describe("a module is made again when what decides it changed", () => {
  it.each<[string, () => Vite.InlineConfig | void]>([
    ["its text", () => write("src/a.ts", 'import { b } from "./b";\nexport const a: number = b + 2;\n')],
    ["a file that takes an import's place", () => write("src/b.ts", "export const b = 7;\n")],
    ["vite's configuration", () => write("vite.config.mjs", "export default { esbuild: { target: 'es2020' } };")],
    ["a value the configuration puts into the text", () => ({ define: { __WHEN__: '"now"' } })],
    ["the mode", () => ({ mode: "other" })],
    ["an environment file", () => write(".env", "VITE_WHERE=here\n")],
    ["a manifest", () => write("package.json", '{ "name": "tree", "type": "module", "imports": {} }')],
    ["a tsconfig", () => write("tsconfig.json", '{ "compilerOptions": { "useDefineForClassFields": false } }')],
    ["the installed packages", () => write("node_modules/.package-lock.json", '{ "packages": {} }')],
  ])("%s", async (_, change) => {
    const over = change() ?? {};
    expect((await ask(over)).made).toBe(1);
    expect((await ask(over)).made).toBe(0);
  });

  it("the file that took the import's place is the one the module now names", async () => {
    write("src/b.ts", "export const b = 7;\n");
    expect((await ask()).code).toContain('"/src/b.ts"');
    rmSync(join(root, "src/b.ts"));
    expect((await ask()).code).toContain('"/src/b/index.ts"');
  });

  it("whether a jsdom or a node test asks, and each gets its own", async () => {
    const web = await ask({}, false);
    expect(web.made).toBe(1);
    expect(await ask({}, false)).toEqual({ code: web.code, made: 0, known: true });
  });
});

it("a file edited while a run reads it, and edited back, is not kept under the text it had", async () => {
  const [fault, good] = ["export const a = 'fault';\n", "export const a = 'good';\n"] as const;
  write("src/a.ts", fault);
  const run = await ask({}, true, { before: () => write("src/a.ts", good), after: () => write("src/a.ts", fault) });
  expect(run.code).toContain("good");
  expect((await ask()).code).toContain("fault");
});

it.each<[string, string, boolean]>([
  ["an import", "import(`./words/${x}.json`)", true],
  ["an address in a page test", "new URL(`./words/${x}.json`, import.meta.url).href", false],
  ["a glob", 'import.meta.glob("./words/*.json")', true],
])("a file that joins the ones a put-together name can reach is reached: %s", async (_, reach, ssr) => {
  write("src/words/de.json", "{}");
  write("src/a.ts", `export const words = (x: string) => ${reach};\n`);
  expect((await ask({}, ssr)).code).not.toContain("fr.json");
  write("src/words/fr.json", "{}");
  expect((await ask({}, ssr)).code).toContain("fr.json");
});

it("two runs at once on one checkout both get the whole module", async () => {
  write("src/a.ts", 'import { b } from "./b";\nexport const a: number = b + 3;\n');
  const both = await Promise.all([ask(), ask(), ask()]);
  expect(new Set(both.map((run) => run.code)).size).toBe(1);
  expect((await ask()).made).toBe(0);
});

it("a store of other settings nobody used for two days leaves, one of yesterday stays", async () => {
  const [old, recent] = ["old", "recent"].map((name) => join(root, "node_modules/.cache/ohmail-transforms", name)) as [string, string];
  const days = (n: number) => new Date(Date.now() - n * 24 * 3_600_000);
  for (const [store, age] of [[old, 3], [recent, 1]] as const) { mkdirSync(store); utimesSync(store, days(age), days(age)); }
  await ask({ mode: "other" });
  expect([existsSync(old), existsSync(recent)]).toEqual([false, true]);
});
