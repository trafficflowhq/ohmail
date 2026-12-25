// @services: none — compares test plans without starting jobs
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { composeOutputs, decideScope, select, summaryText, MAIL_SMOKE, CORE, SAFETY, type Ctx, type Plan } from "../.github/scripts/ci-select.mjs";
import { testFiles } from "./support/ci-shards.mjs";
import { publicPath } from "./support/public-root.mjs";

const ROOT = publicPath(".");
const repository = "trafficflowhq/ohmail";
const head = { repo: { full_name: repository }, ref: "pr/batch-example" };
const pr = { head, base: { ref: "next" }, user: { type: "User" }, author_association: "MEMBER" };
const candidate = { event_name: "pull_request", repository, actor: "person", triggering_actor: "person",
  event: { pull_request: pr }, candidateMode: "shadow" } as const;
const changes = [{ s: "M", p: "packages/api/test/message-bodies.pg.test.ts" }];
const scope = (ctx: Ctx) => decideScope({ ctx, changes }).scope;

it("selects for a trusted batch and a direct dispatch with a pinned base alone", () => {
  expect(scope(candidate)).toBe("selected");
  for (const change of [{ head: { ...head, repo: { full_name: "a/fork" } } }, { author_association: "NONE" }, { base: { ref: "main" } }]) {
    expect(scope({ ...candidate, event: { pull_request: { ...pr, ...change } } })).toBe("whole");
  }
  const dispatch = { ...candidate, event_name: "workflow_dispatch", ref: "refs/heads/pr/batch-example",
    event: { inputs: { base_sha: "a".repeat(40) } } };
  expect(scope(dispatch)).toBe("selected");
  expect(scope({ ...dispatch, event: {} })).toBe("whole");
  expect(scope({ ...dispatch, ref: "refs/heads/next" })).toBe("whole");
  expect(scope({ ...dispatch, triggering_actor: "someone[bot]" })).toBe("whole");
  for (const p of [".github/scripts/ci-select.mjs", ".github/workflows/ci.yml"]) {
    expect(decideScope({ ctx: candidate, changes: [{ s: "A", p }] }).scope, p).toBe("whole");
  }
  // Every test, but as a plan: the landing waits for the jobs that hold the change's own.
  for (const p of ["patches/some-dep@1.0.0.patch", "tools/tsconfig.base.json", "apps/worker/src/start/service.ts",
    "packages/client-engine/src/engine/index.ts", "packages/db/drizzle/0001_change.sql", "package-lock.json"]) {
    expect(decideScope({ ctx: candidate, changes: [{ s: "A", p }] }), p).toMatchObject({ scope: "selected", all: true, capped: [{ p }] });
  }
  expect(decideScope({ ctx: candidate, changes: [{ s: "D", p: "packages/core/src/gone.ts" }] })).toMatchObject({ scope: "selected", all: true });
  // Another workflow is read by the tests that name it, and decides nothing here.
  expect(decideScope({ ctx: candidate, changes: [{ s: "M", p: ".github/workflows/build.yml" }] }).scope).toBe("selected");
});

it("plans a batch as a pull request into next: the core in both projects and what the change reaches, in any workspace", async () => {
  const reached = "packages/api/test/account-delete.test.ts", far = "packages/db/test/sqlite-matrix.test.ts";
  const sqlite = ["apps/sidecar/test/phone-engine-boot.test.ts", "apps/worker/test/bounce-cites-own-sent.test.ts",
    "packages/services/test/search-budget-phone.test.ts", "packages/services/test/send-service.test.ts"];
  const plan = await select({ ctx: candidate, changes, graph: async () => ({ related: [reached, far], all: [reached, far, ...sqlite] }) }) as Plan;
  expect(plan.scope).toBe("selected");
  const files = [...plan.shards.flatMap(s => s.files.split("\n")), ...plan.alone];
  expect(files).toEqual(expect.arrayContaining([changes[0]!.p, reached, "apps/mobile/test/engine-bundle-loads.test.ts",
    "apps/sidecar/test/phone-engine-boot.test.ts", "apps/sidecar/test/slow/cloud-signin.test.ts",
    "packages/client-engine/test/draft-outbox-recovery.test.ts", "packages/db/test/account-isolation-is-a-constraint.pg.test.ts",
    "packages/api/test/send-duplicate-guard.pg.test.ts"]));
  expect(plan.sqlite?.flatMap(s => s.files.split("\n"))).toEqual(expect.arrayContaining([reached, ...sqlite]));
  expect(files).toContain(far);
  expect([plan.mode, plan.left]).toEqual(["direct", undefined]);
}, 30000);

it("runs every test of a batch with a migration, the change's own in its first jobs", async () => {
  const cs = await import("./support/ci-shards.mjs");
  const files = cs.testFiles(ROOT), desktop = new Set(cs.desktopFiles(ROOT, files)), alone = new Set(cs.aloneFiles(ROOT, files));
  const plan = await select({ ctx: candidate, changes: [{ s: "A", p: "packages/db/drizzle/0001_change.sql" }], graph: async () => ({ related: [], all: files }) }) as Plan;
  const handed = plan.shards.flatMap((s) => s.files.split("\n"));
  expect(handed.sort()).toEqual(files.filter((f) => !desktop.has(f) && !alone.has(f)));
  const own = plan.shards.filter((s) => s.own).flatMap((s) => s.files.split("\n"));
  expect(own).toEqual(expect.arrayContaining([...MAIL_SMOKE, ...files.filter((f) => /^packages\/db(?:-mail)?\/test\//.test(f) && !alone.has(f) && !desktop.has(f))]));
  expect(own.length).toBeLessThan(handed.length / 2);
  // The database's own alone files are waited for; the rest of them are left to the night by name.
  expect(plan.alone.every((f) => /^packages\/db(?:-mail)?\//.test(f))).toBe(true);
  expect([...plan.alone, ...plan.left!.map((l) => l.file)].sort()).toEqual([...alone].sort());
}, 60000);

it("gives a whole batch the core as jobs of its own to wait for, and no other whole run", () => {
  const outputs = (event: unknown) => execFileSync(process.execPath, [publicPath("github/scripts/ci-select.mjs"), "outputs", "--plan", "none",
    "--event", JSON.stringify(event), "--scope", "whole", "--scope-why", "the suite workflow or its selector", "--indexes", "[0,2]", "--sqlite-indexes", "[0]", "--alone", "[]"], { encoding: "utf8" });
  const shards = (event: unknown) => JSON.parse(/^shards=(.*)$/m.exec(outputs(event))![1]!) as Array<{ shard: number | string; files?: string; own?: boolean }>;
  const batch = shards({ ...candidate, candidateMode: "reach" });
  const core = batch.filter((s) => s.own);
  expect(core.length).toBeGreaterThan(0);
  expect(batch.slice(0, core.length)).toEqual(core);
  expect(core.flatMap((s) => s.files!.split("\n"))).toEqual(expect.arrayContaining(MAIL_SMOKE));
  expect(batch.slice(core.length).map((s) => s.shard)).toEqual([0, "2a", "2b"]);
  expect(shards({ event_name: "schedule", repository, actor: "person", triggering_actor: "person", event: {} }).map((s) => s.shard)).toEqual([0, "2a", "2b"]);
});

it("publishes whole matrices in shadow and rejects incomplete reach plans", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-candidate-"));
  try {
    const path = join(dir, "plan.json");
    const outputs = (candidateMode: string, files: string[], sqlite: null | [] = null) => {
      writeFileSync(path, JSON.stringify({ scope: "selected", why: "control", alone: [], sqlite,
        shards: [{ shard: 0, files: files.join("\n"), dovecot: "no" }] }));
      return execFileSync(process.execPath, [publicPath("github/scripts/ci-select.mjs"), "outputs", "--plan", path,
        "--event", JSON.stringify({ ...candidate, candidateMode }), "--scope", "selected", "--select-outcome", "success",
        "--indexes", "[0,1]", "--sqlite-indexes", "[0]", "--alone", "[]"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    };
    expect(outputs("shadow", MAIL_SMOKE)).toContain('shards=[{"shard":0},{"shard":1}]');
    expect(outputs("reach", MAIL_SMOKE)).toContain("scope=selected");
    expect(outputs("reach", MAIL_SMOKE, [])).toContain("scope=whole");
    expect(outputs("reach", MAIL_SMOKE.slice(1))).toContain("scope=whole");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("starts no suite for a landing batch or a release into main, and keeps every other run as it was", () => {
  const land = { ...candidate, candidateMode: "land" } as const;
  // Whatever the batch changes: the suite it started was cancelled by its merge.
  for (const p of ["packages/api/test/message-bodies.pg.test.ts", "packages/db/drizzle/0001_change.sql", ".github/scripts/ci-select.mjs"]) {
    expect(decideScope({ ctx: land, changes: [{ s: "M", p }] }).scope, p).toBe("build-only");
  }
  const into = (over: object) => ({ ...land, event: { pull_request: { ...pr, ...over } } });
  const release = { base: { ref: "main" }, head: { ...head, ref: "pr/release-example" } };
  expect(scope(into(release))).toBe("build-only");
  // A batch into main, a fork, a stranger and a bot are proven whole, as before.
  for (const over of [{ base: { ref: "main" } }, { head: { ...head, repo: { full_name: "a/fork" } } }, { author_association: "NONE" },
    { ...release, head: { ...release.head, repo: { full_name: "a/fork" } } }, { ...release, author_association: "NONE" }]) {
    expect(scope(into(over))).toBe("whole");
  }
  expect(scope({ ...land, actor: "someone[bot]" })).toBe("whole");
  // The release's own run and the nightly are dispatches and a schedule: whole.
  expect(scope({ ...land, event_name: "workflow_dispatch", ref: "refs/heads/pr/whole-example", event: {} })).toBe("whole");
  expect(scope({ ...land, event_name: "workflow_dispatch", ref: "refs/heads/next", event: {} })).toBe("whole");
  expect(scope({ ...land, event_name: "schedule", event: {} })).toBe("whole");
  // Any other pull request of a maintainer into next runs what its change can reach.
  expect(scope(into({ head: { ...head, ref: "pr/one-change" } }))).toBe("selected");
});

describe("the release set", () => {
  const list = "test/support/ci-ever-red.json";
  const dispatch = (base_sha: string): Ctx => ({
    ...candidate,
    event_name: "workflow_dispatch", ref: "refs/heads/pr/release-example", candidateMode: "land",
    event: { inputs: { set: "release", base_sha } },
  });

  let dir: string;
  let time: number;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "ci-release-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git",
    ["-c", "user.name=test", "-c", "user.email=test", "-c", "commit.gpgsign=false", ...args],
    { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: String(time) } }).trim();
  const plant = (files: Record<string, string>) => {
    time = 1_000_000_000;
    git("init", "-q");
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git("add", ".");
    git("commit", "-q", "-m", "base");
    time += 15 * 86400;
    return git("rev-parse", "HEAD");
  };

  it("keeps the core, safety, direct tests, past failures and the last two days, even beyond the cap", async () => {
    const path = (name: string) => `packages/mail/test/${name}.test.ts`;
    const own = path("send"), near = path("uses"), far = path("distant"), reader = path("reader");
    const red = path("alone"), recent = path("recent"), safety = path("safe"), core = "test/core.test.ts";
    const source = "packages/mail/src/send.ts";
    const base = plant({
      [CORE]: JSON.stringify({ mail: [core] }), [core]: "", [own]: "", [near]: 'import "../src/send.js";', [far]: 'import "./uses.test.js";', [safety]: "", [red]: `// ${["@postpush", "alone"].join(": ")}\n`,
      [reader]: `readFileSync("${source}");`, [list]: JSON.stringify([red]),
      [SAFETY]: JSON.stringify({ mail: { code: "other", tests: [safety] } }),
    });
    writeFileSync(join(dir, recent), "");
    git("add", ".");
    git("commit", "-q", "-m", "test");
    time += 86400;
    mkdirSync(dirname(join(dir, source)), { recursive: true });
    writeFileSync(join(dir, source), "export const send = true;");
    git("add", ".");
    git("commit", "-q", "-m", "change");
    const headSha = git("rev-parse", "HEAD");
    const graph = async () => ({ all: [core, red, far, recent], related: [near, far], far: { [near]: 1, [far]: 2 } });
    const suite = Object.fromEntries(testFiles(dir).map(f => [f, 600_000]));
    const plan = await select({ root: dir, ctx: dispatch(base), graph, costs: { suite } }) as Plan;
    expect(plan.scope).toBe("selected");
    expect(plan.shards.flatMap(s => s.files.split("\n")).sort()).toEqual([core, safety, own, near, recent].sort());
    expect(plan.alone).toEqual([red]);
    expect(plan.sqlite?.flatMap(s => s.files.split("\n")).sort()).toEqual([core, red, recent].sort());
    const out = composeOutputs({ indexes: [0], sqliteIndexes: [0], alone: [red], scope: "selected", selectOutcome: "success", plan });
    expect(summaryText(out)).toMatch(/6 files.*60 min.*2 files.*20 min.*nightly/);
    expect(summaryText(out)).toMatch(/75%/);
    expect(summaryText(out)).toContain("ever-red");
    const unchanged = await select({ root: dir, ctx: dispatch(headSha), graph: async () => ({ all: [], related: [] }) }) as Plan;
    expect(unchanged.shards.flatMap(s => s.files.split("\n")).sort()).toEqual([core, safety, recent].sort());
    for (const bad of ["{", "[false]"]) {
      writeFileSync(join(dir, list), bad);
      expect((await select({ root: dir, ctx: dispatch(base), graph })).scope).toBe("whole");
    }
  });

  it("counts each importing file once and keeps named tests of widely shared code", async () => {
    const core = "test/core.test.ts", own = "packages/mail/test/shared.test.ts";
    const tests = Array.from({ length: 26 }, (_, i) => `packages/mail/test/use-${i}.test.ts`);
    const files = Object.fromEntries(tests.map((f, i) => [f, 'import "../src/shared.js";\n'
      + (i < 25 ? 'import "../src/send.js";\nimport("../src/send.js");' : "")]));
    plant({
      [CORE]: JSON.stringify({ mail: [core] }), [core]: "", [own]: "", ...files,
      [SAFETY]: JSON.stringify({ mail: { tests: [core] } }), [list]: JSON.stringify([core]),
      "packages/mail/src/shared.ts": "", "packages/mail/src/send.ts": "",
    });
    git("commit", "--allow-empty", "-qm", "head");
    const plan = await select({ root: dir, ctx: dispatch(git("rev-parse", "HEAD")),
      changes: ["shared", "send"].map(name => ({ s: "M", p: `packages/mail/src/${name}.ts` })),
      graph: async () => ({ all: [], related: tests }),
      costs: { suite: Object.fromEntries(tests.map(f => [f, 50000])) },
    }) as Plan;
    expect(plan.shards.flatMap(s => s.files.split("\n")).sort()).toEqual([core, own, ...tests.slice(0, 25)].sort());
    expect(plan.shards).toHaveLength(1);
  });

  it("starts at the common base, ignores stale paths and separates the last two days from the range", async () => {
    const core = "test/core.test.ts", old = "test/old.test.ts", changed = "test/changed.test.ts";
    const harness = "test/ci-select.test.ts", recent = "test/recent.test.ts";
    plant({
      [CORE]: JSON.stringify({ mail: [core] }), [core]: "", [harness]: "",
      [SAFETY]: JSON.stringify({ mail: { tests: [core] } }), [list]: JSON.stringify(["test/gone.test.ts"]),
    });
    const add = (file: string) => {
      writeFileSync(join(dir, file), "");
      git("add", ".");
      git("commit", "-qm", "change");
    };
    add(old);
    const tag = git("commit-tree", "HEAD^1^{tree}", "-p", "HEAD", "-m", "tag");
    add(changed);
    time += 3 * 86400;
    add(recent);
    const graph = async () => ({ all: [], related: [] });
    const ctx = dispatch(tag);
    const plan = await select({ root: dir, ctx, graph }) as Plan;
    expect(plan.shards.flatMap(s => s.files.split("\n")).sort()).toEqual([changed, core, recent].sort());
    for (const p of [".github/workflows/ci.yml", "test/setup/start.ts", "package-lock.json"]) {
      const run = await select({ root: dir, ctx, graph, changes: [{ s: "M", p }] }) as Plan;
      expect(run.shards.flatMap(s => s.files.split("\n")).sort()).toEqual([core, harness, recent].sort());
    }
  });

  it("requires a trusted dispatch, a common base, and refuses data changes", () => {
    const sql = "packages/db/drizzle/change.sql";
    const headSha = plant({ "test/core.test.ts": "", [sql]: "ALTER TABLE mail ADD COLUMN subject text;" });
    const ctx = dispatch(headSha);
    const scope = (event: Ctx, changes?: { s: string; p: string }[]) => decideScope({ root: dir, ctx: event, changes }).scope;
    expect(scope(ctx)).toBe("selected");
    const unrelated = git("commit-tree", "HEAD^{tree}", "-m", "other");
    for (const event of [dispatch(""), dispatch(unrelated), dispatch("a".repeat(40)), { ...ctx, actor: "app[bot]" },
      { ...ctx, triggering_actor: "app[bot]" }, { ...ctx, repository: "other/fork" }, { ...ctx, ref: "refs/heads/next" }]) {
      expect(scope(event)).toBe("whole");
    }
    for (const file of [list, "test/setup/start.ts", "test/vitest.sqlite.config.ts", "package-lock.json"]) {
      expect(scope(ctx, [{ s: "M", p: file }]), file).toBe("selected");
    }
    const migration = [{ s: "A", p: sql }];
    expect(scope(ctx, migration)).toBe("selected");
    writeFileSync(join(dir, sql), "ALTER TABLE mail ADD COLUMN subject text; UPDATE mail SET subject = '';");
    expect(scope(ctx, migration)).toBe("whole");
  });

  it("lists existing tests once in path order", () => {
    const paths = JSON.parse(readFileSync(join(ROOT, list), "utf8")) as string[];
    const files = new Set(testFiles(ROOT));
    expect(paths.length).toBeGreaterThan(0);
    expect(paths).toEqual([...new Set(paths)].sort());
    expect(paths.filter(f => !files.has(f))).toEqual([]);
  });

  it("shows that nothing waits for the nightly when a release runs whole", () => {
    plant({
      "test/sample.test.ts": "",
      "test/support/ci-costs.json": JSON.stringify({ suite: { "test/sample.test.ts": 120_000 } }),
    });
    const summary = join(dir, "summary");
    const event = { event_name: "workflow_dispatch", event: { inputs: { set: "release" } } };
    execFileSync(process.execPath, [publicPath("github/scripts/ci-select.mjs"), "outputs", "--root", dir, "--event", JSON.stringify(event),
      "--scope", "whole", "--indexes", "[0]", "--sqlite-indexes", "[0]", "--alone", "[]"],
    { env: { ...process.env, GITHUB_STEP_SUMMARY: summary } });
    expect(readFileSync(summary, "utf8")).toMatch(/1 file.*2 min.*0 files.*nightly/);
  });
});
