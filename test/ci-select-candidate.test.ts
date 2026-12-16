// @services: none — compares test plans without starting jobs
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { expect, it } from "vitest";
import { decideScope, select, MAIL_SMOKE, type Ctx, type Plan } from "../.github/scripts/ci-select.mjs";
import { publicPath } from "./support/public-root.mjs";

const repository = "trafficflowhq/ohmail";
const head = { repo: { full_name: repository }, ref: "pr/batch-example" };
const pr = { head, base: { ref: "next" }, user: { type: "User" }, author_association: "MEMBER" };
const candidate = { event_name: "pull_request", repository, actor: "person", triggering_actor: "person",
  event: { pull_request: pr }, candidateMode: "shadow" } as const;
const changes = [{ s: "M", p: "packages/api/test/message-bodies.pg.test.ts" }];
const scope = (ctx: Ctx) => decideScope({ ctx, changes }).scope;

it("only shadows a trusted batch and a direct dispatch with a pinned base", () => {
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
  for (const p of [".github/scripts/ci-select.mjs", ".github/workflows/build.yml", "apps/worker/src/start/service.ts",
    "packages/client-engine/src/engine/index.ts", "packages/db/drizzle/0001_change.sql", "package-lock.json"]) {
    expect(decideScope({ ctx: candidate, changes: [{ s: "A", p }] }).scope).toBe("whole");
  }
});

it("keeps the mail checks and cross-package dependencies in both projects without a cap", async () => {
  const reached = "packages/db/test/sqlite-matrix.test.ts";
  const sqlite = ["apps/sidecar/test/phone-engine-boot.test.ts", "apps/worker/test/bounce-cites-own-sent.test.ts",
    "packages/services/test/search-budget-phone.test.ts", "packages/services/test/send-service.test.ts"];
  const plan = await select({ ctx: candidate, changes, graph: async () => ({ related: [reached], all: [reached, ...sqlite] }) }) as Plan;
  expect(plan.scope).toBe("selected");
  const files = [...plan.shards.flatMap(s => s.files.split("\n")), ...plan.alone];
  expect(files).toEqual(expect.arrayContaining([changes[0]!.p, reached, "apps/mobile/test/engine-bundle-loads.test.ts",
    "apps/sidecar/test/phone-engine-boot.test.ts", "apps/sidecar/test/slow/cloud-signin.test.ts",
    "packages/client-engine/test/draft-outbox-recovery.test.ts", "packages/db/test/account-isolation-is-a-constraint.pg.test.ts",
    "packages/api/test/send-duplicate-guard.pg.test.ts"]));
  expect(plan.sqlite?.flatMap(s => s.files.split("\n"))).toEqual(expect.arrayContaining([reached, ...sqlite]));
  expect(plan.mode).toBeUndefined();
}, 30000);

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
