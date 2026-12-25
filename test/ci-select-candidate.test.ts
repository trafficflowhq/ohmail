// @services: none — compares test plans without starting jobs
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { expect, it } from "vitest";
import { decideScope, select, MAIL_SMOKE, type Ctx, type Plan } from "../.github/scripts/ci-select.mjs";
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
