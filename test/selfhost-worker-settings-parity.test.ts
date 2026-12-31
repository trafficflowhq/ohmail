import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { quietConfigFrom, folderSkipFrom, gateReturnFrom } from "../apps/worker/src/config.js";

/**
 * A setting the self-host guide names must REACH THE CONTAINER. The guide (docs/self-host/README.md)
 * tells the operator to set the worker's quiet-sync, folder-skip and gate-return variables; compose
 * hands a container only what its `environment:` block lists, so a name the guide gives and the block
 * lacks is a value written into `.env` and dropped without a word. Three claims:
 *
 *  1. Every `TF_…` name in the guide's worker sections stands in the organizer's block. The mail
 *     scan interval is the one with two readers — the api arms the mail wake from it too — so it
 *     is asserted on the api's block as well.
 *  2. The block's defaults are the worker's own defaults: the reader itself, run over the values
 *     compose would hand the container, returns today's configuration and refuses nothing. A
 *     default the reader refuses would stop the boot; one that differs would change behaviour on
 *     a stack whose `.env` names none of them.
 *  3. No file in deploy/selfhost names a `pnpm` script that no package.json in the workspace
 *     defines — the fix for the comment that named a check nobody could run.
 */

const r = (p: string): string => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");

const COMPOSE = r("../deploy/selfhost/docker-compose.yml");
const README = r("../docs/self-host/README.md");

/** One service's `environment:` assignments, name → value text (parsed by indentation, as the sister tests do). */
function envAssignments(service: string): Map<string, string> {
  const lines = COMPOSE.split("\n");
  const start = lines.findIndex((l) => l.trimEnd() === `  ${service}:`);
  expect(start, `no \`${service}\` service`).toBeGreaterThan(-1);
  const out = new Map<string, string>();
  let inEnv = false;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^ {2}\S/.test(line)) break;
    if (/^ {4}environment:\s*$/.test(line)) { inEnv = true; continue; }
    if (!inEnv) continue;
    if (/^ {4}\S/.test(line)) break;
    const m = /^ {6}([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (m) out.set(m[1]!, m[2]!.trim());
  }
  return out;
}

const ORGANIZER = envAssignments("organizer");
const API = envAssignments("api");
/** The one setting `.env` names otherwise than the worker reads it: the api's own health secret stands beside it. */
const ENV_NAME: Readonly<Record<string, string>> = { TF_HEALTH_SECRET: "TF_ORGANIZER_HEALTH_SECRET" };
/** The worker's line for a setting the guide names by either name, once it reads the right one from `.env`. */
const organizerLine = (named: string) => {
  const name = Object.keys(ENV_NAME).find((own) => ENV_NAME[own] === named) ?? named;
  const line = ORGANIZER.get(name);
  return line?.startsWith(`\${${ENV_NAME[name] ?? name}:-`) ? line : undefined;
};

/** The guide sections about the worker, by their headings. */
const WORKER_GUIDE_SECTIONS = ["Letters from people you know", "Quiet mailbox settings", "Large mailboxes"] as const;

/** Every `TF_…` name in those sections, tables and sentences alike. */
function guideNames(): string[] {
  const names = new Set<string>();
  for (const heading of WORKER_GUIDE_SECTIONS) {
    const at = README.indexOf(`### ${heading}\n`);
    expect(at, `the guide has no section "${heading}"`).toBeGreaterThan(-1);
    const body = README.slice(at);
    const end = body.indexOf("\n#", body.indexOf("\n") + 1);
    const span = end === -1 ? body : body.slice(0, end);
    for (const m of span.matchAll(/TF_[A-Z][A-Z0-9_]*/g)) names.add(m[0]!);
  }
  return [...names].sort();
}

describe("every setting the guide names reaches the container", () => {
  it("the scan of the guide's worker sections is not vacuous", () => {
    expect(guideNames().length, "the guide sections name nothing, so this file checks nothing").toBeGreaterThanOrEqual(9);
  });

  it.each(guideNames())("%s stands in the organizer's environment block", (name) => {
    expect(organizerLine(name) !== undefined, `${name} is documented for the worker but compose drops it`).toBe(true);
  });

  it("the mail scan interval reaches the api too — the api arms the mail wake from it", () => {
    // packages/db's change-log arms the mail wake only above 3000, and the api is a reader;
    // the guide says to set this on the API and the worker together.
    expect(API.has("TF_SYNC_KICK_QUIET_FLOOR_MS")).toBe(true);
  });
});

describe("the block's defaults are the worker's own defaults", () => {
  it("the reader runs over the compose defaults and returns today's configuration, refusing nothing", () => {
    const env: Record<string, string> = {};
    for (const name of guideNames()) {
      const line = organizerLine(name);
      expect(line, `${name} is missing from the organizer's block`).toBeDefined();
      const m = /^\$\{[A-Z][A-Z0-9_]*:-(.*)\}$/.exec(line!);
      expect(m, `${name} is not a ${"${NAME:-default}"} passthrough: ${line}`).not.toBeNull();
      env[name] = m![1]!;
    }
    expect(quietConfigFrom(env)).toEqual({
      idleRearm: false,
      quietFloorMs: 3000,
      quietTail: "off",
      quietTailFloorMs: 300000,
      quietTurn: "off",
      quietProfiles: [],
      quietFullMs: 600_000,
    });
    expect(folderSkipFrom(env)).toBe("off");
    expect(gateReturnFrom(env)).toBe("on");
  });
});

describe("no deploy file names a script that does not exist", () => {
  const DEPLOY = fileURLToPath(new URL("../deploy/selfhost", import.meta.url));
  const files = readdirSync(DEPLOY, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile()).map((d) => `${d.parentPath ?? DEPLOY}/${d.name}`)
    .map((p) => p.slice(DEPLOY.length + 1));

  /** Every script name defined by the root or any workspace package.json. */
  const scripts = new Set<string>();
  const root = JSON.parse(r("../package.json")) as { scripts?: Record<string, string>; workspaces?: string[] };
  for (const name of Object.keys(root.scripts ?? {})) scripts.add(name);
  for (const ws of root.workspaces ?? []) {
    const pkg = JSON.parse(r(`../${ws}/package.json`)) as { scripts?: Record<string, string> };
    for (const name of Object.keys(pkg.scripts ?? {})) scripts.add(name);
  }
  /** pnpm's own commands, which are not workspace scripts. */
  const BUILTINS = new Set(["install", "add", "update", "remove", "exec", "dlx", "run"]);

  it("found the deploy files and the workspace scripts at all", () => {
    expect(files.length, "the deploy folder was not read").toBeGreaterThan(3);
    expect(scripts.has("test"), "no package.json was read, so the check below is vacuous").toBe(true);
  });

  it.each(files)("%s names no pnpm script that no package.json defines", (rel) => {
    const body = readFileSync(`${DEPLOY}/${rel}`, "utf8");
    for (const m of body.matchAll(/\bpnpm\s+(?:run\s+)?([a-z][\w:.-]*)/g)) {
      const name = m[1]!;
      expect(scripts.has(name) || BUILTINS.has(name),
        `deploy/selfhost/${rel} names \`pnpm ${name}\` and no package.json defines it`).toBe(true);
    }
  });
});