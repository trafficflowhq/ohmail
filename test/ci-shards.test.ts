// @services: none — reads the workflow's service ports as text
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { afterAll, describe, expect, it } from "vitest";
import {
  ALONE_MARKER, DESKTOP_INSTALL_MARKER, SERVICE_GATE_PREFIX, SHARDS, SQLITE_BUDGET_S, SQLITE_SHARDS, aloneFiles, checkMap, checkSqliteMap, costsFrom, dovecotPinned, hashShard, pack, packSqlite,
  readMap, readSqliteMap, shardFiles, sqliteShardFiles, testFiles, treeCosts, verifyList, verifyReport, verifySqliteReport,
  type ShardMap, type SqliteShardMap,
} from "./support/ci-shards.mjs";
import { publicRel } from "./support/public-root.mjs";
import { laneRoleHostVerdict } from "../scripts/lane-db.mjs";

const yaml = createRequire(import.meta.url)("js-yaml") as { load(text: string): unknown };

/**
 * THE SUITE WORKFLOW AND ITS SHARD MAP. Every test file runs exactly once: in the shard the map names,
 * in the shard its path hashes to when the map does not name it, or alone. And every job that runs the
 * suite does it against a database of its own: TF_REQUIRE_PG set (unset, every pg file skips green),
 * the lane database made first (absent, every pg file refuses at collection), the shared box never
 * named. Each refusal below is also driven against a mutated copy, so none is green for want of a subject.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** The suite workflow, where this checkout keeps it (test/support/public-root.mjs). */
const WORKFLOW = publicRel("github/workflows/ci.yml", ROOT);
const workflowText = readFileSync(join(ROOT, WORKFLOW), "utf8");
const composeText = readFileSync(join(ROOT, "docker-compose.yml"), "utf8");
const dockerignoreText = readFileSync(join(ROOT, "apps/webapp/Dockerfile.dockerignore"), "utf8");
/** The desktop window's program as the root install can compile it: the package's own, without the bundler's config. */
const DESKTOP_WINDOW = "apps/desktop/tsconfig.src.json";
/** Every directory name a checkout holds under apps/ and packages/ (git's tracked set: a fresh checkout's). */
const TRACKED_DIRS = new Set(execFileSync("git", ["ls-files", "-z", "--", "apps", "packages"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 })
  .split("\0").filter(Boolean).flatMap((p) => p.split("/").slice(0, -1)));

/** The directory names the web image's context drops (`**\/<name>` in its dockerignore) that a checkout holds. */
function imageDrops(dockerignore: string, dirs: Set<string> = TRACKED_DIRS): string[] {
  return [...new Set(dockerignore.split("\n").map((l) => /^\*\*\/([\w.-]+)$/.exec(l.trim())?.[1])
    .filter((n): n is string => !!n && dirs.has(n)))].sort();
}

type Step = { name?: string; run?: string; uses?: string; env?: Record<string, unknown> };
type Job = { name?: string; permissions?: unknown; env?: Record<string, unknown>; steps: Step[]; services?: Record<string, { image: string; env?: Record<string, string>; ports?: string[]; options?: string }> };
type Workflow = { on: Record<string, unknown>; permissions?: unknown; env?: Record<string, unknown>; jobs: Record<string, Job> };

/** Every refusal the workflow earns, read from its text against the compose file's and the web image's dockerignore. */
function workflowProblems(text: string, compose: string, imageDrop: string[] = imageDrops(dockerignoreText)): string[] {
  const wf = yaml.load(text) as Workflow;
  const services = (yaml.load(compose) as { services: Record<string, { image: string; shm_size?: string; environment?: Record<string, string>; ports?: string[]; volumes?: string[] }> }).services;
  const problems: string[] = [];
  /* Read-only, set once: no job widens it, and nothing here reads a secret, so a fork's pull request runs it. */
  if (JSON.stringify(wf.permissions) !== JSON.stringify({ contents: "read" })) problems.push(`PERMISSIONS the workflow grants ${JSON.stringify(wf.permissions)}, not contents: read`);
  for (const [id, job] of Object.entries(wf.jobs)) if (job.permissions !== undefined) problems.push(`PERMISSIONS ${id} sets its own permissions`);
  /* Every action at a full commit, its tag in a comment: a tag can be moved, a commit cannot. */
  for (const line of text.split("\n").filter((l) => /^\s*(-\s+)?uses:/.test(l))) {
    if (!/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d[\w.]*$/.test(line)) problems.push(`PIN ${line.trim()} is not a full commit with its tag in a comment`);
  }
  /* GreenMail's port opens before its IMAP server answers, so the wait reads the greeting, never the port alone. */
  for (const [id, job] of Object.entries(wf.jobs)) {
    for (const st of job.steps) if (/Wait for GreenMail/.test(st.name ?? "") && !(st.run ?? "").includes('"* OK"')) problems.push(`GREETING ${id} waits for an open port, not GreenMail's greeting`);
  }
  /* next build type-checks every .ts it can see, and the web image's context drops what its dockerignore
     names: a job that builds the web app drops exactly those a checkout holds, first, or it builds a tree
     no image ever builds. */
  const drops = (r: string) => [...r.matchAll(/-type d -name (\S+) -prune -exec rm -rf \{\} \+/g)].map((m) => m[1]!);
  for (const id of ["webapp-build", "proxy-e2e"]) {
    const runs = (wf.jobs[id]?.steps ?? []).map((st) => st.run ?? "");
    const build = runs.findIndex((r) => /next build|proxy\.e2e\.test\.ts/.test(r) && !drops(r).length && !r.startsWith("cp "));
    const drop = runs.findIndex((r) => drops(r).length > 0);
    if (drop < 0 || build < 0 || drop > build) problems.push(`IMAGE_TREE ${id} builds the web app over test directories the image never sees`);
    const got = [...new Set(runs.flatMap(drops))].sort();
    if (drop >= 0 && got.join(",") !== imageDrop.join(",")) problems.push(`IMAGE_TREE ${id} drops [${got.join(", ")}], the web image's context drops [${imageDrop.join(", ")}]`);
  }
  /* The suite's tests load packages' built output, so every job running the suite builds first (tsc -b). */
  for (const id of ["suite", "alone", "sqlite"]) {
    const runs = (wf.jobs[id]?.steps ?? []).map((st) => st.run ?? "");
    const buildAt = runs.findIndex((r) => /^npm run build$/m.test(r));
    const vitestAt = runs.findIndex((r) => /\bvitest run\b/.test(r));
    if (buildAt < 0 || vitestAt < 0 || buildAt > vitestAt) problems.push(`BUILD ${id} runs vitest before npm run build`);
  }
  /* The required `typecheck` check: the project build, and the web app's own program over its tests too. */
  const typecheckRuns = (Object.values(wf.jobs).find((j) => j.name === "typecheck")?.steps ?? []).map((st) => st.run ?? "");
  if (!typecheckRuns.some((r) => /^npm run build$/m.test(r))) problems.push("TYPECHECK the typecheck job does not run npm run build");
  if (!typecheckRuns.some((r) => r.includes("tsc --noEmit -p apps/webapp/tsconfig.json"))) problems.push("TYPECHECK the typecheck job does not compile the web app's program");
  /* The desktop window's sources are in neither of those two programs, and no other required check compiles them. */
  if (!typecheckRuns.some((r) => r.includes(`tsc --noEmit -p ${DESKTOP_WINDOW}`))) problems.push("TYPECHECK the typecheck job does not compile the desktop window's sources");
  if (typecheckRuns.some((r) => drops(r).length)) problems.push("TYPECHECK the typecheck job drops test directories, and the web app's program reads its tests");
  /* The desktop job runs the desktop's own files on the desktop's own install, and reads its report back. */
  const desktopRuns = (wf.jobs.desktop?.steps ?? []).map((st) => st.run ?? "");
  const installAt = desktopRuns.findIndex((r) => /cd apps\/desktop && (bash "\$GITHUB_WORKSPACE\/\.github\/scripts\/retry-infra\.sh" npm-network -- )?npm ci/.test(r));
  const deskVitestAt = desktopRuns.findIndex((r) => /\bvitest run\b/.test(r));
  if (installAt < 0 || deskVitestAt < 0 || installAt > deskVitestAt) problems.push("DESKTOP the desktop job runs vitest before it installs apps/desktop's own tree");
  if (!desktopRuns.some((r) => r.includes("node test/support/ci-shards.mjs --desktop"))) problems.push("DESKTOP the desktop job does not take its files from the shard map");
  if (!desktopRuns.some((r) => r.includes("node test/support/ci-shards.mjs --verify-report desktop"))) problems.push("DESKTOP the desktop job does not read its report back");
  if (text.includes("OHMAIL_FREEZE")) problems.push("FREEZE the workflow names OHMAIL_FREEZE — the shared box is never a CI database");
  for (const [id, job] of Object.entries(wf.jobs)) {
    const runs = job.steps.map((s) => s.run ?? "");
    const vitestAt = runs.findIndex((r) => /\bvitest run\b/.test(r));
    /* The desktop job's files dial no database (test/ci-shards-desktop.test.ts holds that), so it starts none. */
    if (vitestAt < 0 || id === "desktop") continue;
    const step = job.steps[vitestAt];
    if (String(job.env?.TF_REQUIRE_PG ?? step.env?.TF_REQUIRE_PG) !== "1") problems.push(`REQUIRE_PG ${id} runs vitest without TF_REQUIRE_PG "1"`);
    const laneAt = runs.findIndex((r) => r.includes("scripts/lane-db.sh"));
    if (laneAt < 0 || laneAt > vitestAt) problems.push(`LANE_DB ${id} runs vitest before it makes its own database with scripts/lane-db.sh`);
  }
  const hostPort = (p: string) => p.split(":").slice(-2).join(":");
  for (const [id, job] of Object.entries(wf.jobs)) {
    for (const [name, svc] of Object.entries(job.services ?? {})) {
      /* `postgres` is compose's `db`; `postgres-N`, a second server on another major, is its `db-N`. */
      const twin = services[name === "postgres" ? "db" : name.replace(/^postgres-(\d+)$/, "db-$1")];
      if (!twin) { problems.push(`SERVICE ${id}.${name} has no twin in docker-compose.yml`); continue; }
      if (svc.image !== twin.image) problems.push(`IMAGE ${id}.${name} is ${svc.image}, docker-compose.yml runs ${twin.image}`);
      const want = (twin.ports ?? []).map((p) => hostPort(p.replace(/\s+#.*$/, ""))).sort();
      if (JSON.stringify([...(svc.ports ?? [])].sort()) !== JSON.stringify(want)) problems.push(`PORTS ${id}.${name} maps ${svc.ports}, docker-compose.yml ${want}`);
      for (const [k, v] of Object.entries(twin.environment ?? {})) {
        if (svc.env?.[k] !== v) problems.push(`ENV ${id}.${name} ${k} differs from docker-compose.yml`);
      }
      if (twin.shm_size && !(svc.options ?? "").includes(`--shm-size=${twin.shm_size}`)) problems.push(`SHM ${id}.${name} lacks --shm-size=${twin.shm_size}`);
    }
  }
  /* scripts/lane-db.sh makes its database on the box's port and on no other, unless the port is named to it:
     a job that starts its Postgres elsewhere names that port where the step reads it, by the script's own verdict. */
  for (const [id, job] of Object.entries(wf.jobs)) {
    const lane = job.steps.find((st) => (st.run ?? "").includes("scripts/lane-db.sh"));
    if (!lane) continue;
    const env = Object.fromEntries(Object.entries({ ...wf.env, ...job.env, ...lane.env }).map(([k, v]) => [k, String(v)]));
    for (const [name, svc] of Object.entries(job.services ?? {})) {
      if (name !== "postgres" && !/^postgres-\d+$/.test(name)) continue;
      for (const published of svc.ports ?? []) {
        const verdict = laneRoleHostVerdict(`postgres://localhost:${published.split(":").slice(-2)[0]}/x`, env);
        if (!verdict.ok) problems.push(`LANE_PORT ${id}.${name}: ${verdict.say}`);
      }
    }
  }
  /* RustFS and Dovecot start by `docker run` (a service cannot be given a command or a checkout file). */
  const runText = Object.values(wf.jobs).flatMap((j) => j.steps.map((s) => s.run ?? "")).join("\n");
  for (const [name, port] of [["rustfs", "3902:9000"], ["dovecot", "3144:143"]] as const) {
    if (!runText.includes(services[name].image)) problems.push(`IMAGE ${name} is not started at docker-compose.yml's ${services[name].image}`);
    if (!runText.includes(`-p 127.0.0.1:${port}`)) problems.push(`PORTS ${name} is not published at 127.0.0.1:${port}`);
  }
  if (!runText.includes("/test/dovecot/dovecot.conf:/etc/dovecot/dovecot.conf:ro")) problems.push("DOVECOT_CONF the checkout's dovecot.conf is not mounted");
  return problems;
}

describe("the suite workflow", () => {
  const wf = yaml.load(workflowText) as Workflow;

  it("is admitted whole: every vitest job requires Postgres, makes its database first, and runs compose's services", () => {
    expect(workflowProblems(workflowText, composeText)).toEqual([]);
    // The census has subjects: the jobs it judged really run vitest, and the services are really there.
    const vitestJobs = Object.entries(wf.jobs).filter(([, j]) => j.steps.some((s) => /\bvitest run\b/.test(s.run ?? ""))).map(([id]) => id);
    expect(vitestJobs.sort()).toEqual(["alone", "desktop", "proxy-e2e", "sqlite", "suite"]);
    expect(Object.keys(wf.jobs.suite.services ?? {}).sort()).toEqual(["greenmail", "postgres"]);
  });

  it("the judged search budget, in a workflow of its own, keeps a vitest job's rules", () => {
    const text = readFileSync(join(ROOT, publicRel("github/workflows/search-budget.yml", ROOT)), "utf8");
    /* Only the checks that name ci.yml's own jobs, and the RustFS and Dovecot it starts, find nothing to read there. */
    const absent = (p: string) => /^(IMAGE_TREE (webapp-build|proxy-e2e)|BUILD (suite|alone|sqlite)|TYPECHECK|DESKTOP|(IMAGE|PORTS) (rustfs|dovecot)|DOVECOT_CONF) /.test(p);
    expect(workflowProblems(text, composeText).filter((p) => !absent(p))).toEqual([]);
    const loose = text.replace('      TF_REQUIRE_PG: "1"\n', "").replace("image: ghcr.io/trafficflowhq/mirror-postgres:", "image: ghcr.io/x/postgres:");
    expect(workflowProblems(loose, composeText).filter((p) => !absent(p)).map((p) => p.split(" ").slice(0, 2).join(" ")))
      .toEqual(["REQUIRE_PG search-budget", "IMAGE search-budget.postgres"]);
  });

  it("the transition's nightly on Postgres 17 runs after the budget, on compose's second server", () => {
    const text = readFileSync(join(ROOT, publicRel("github/workflows/search-budget.yml", ROOT)), "utf8");
    const wf = yaml.load(text) as Workflow & { jobs: Record<string, { needs?: string | string[] }> };
    expect([wf.jobs["transition-nightly-pg17"]!.needs].flat()).toEqual(["search-budget"]);
    // The two files it runs are the ones ci.yml's nightly runs alone on the test stack's server.
    const run = wf.jobs["transition-nightly-pg17"]!.steps.map((st) => st.run ?? "").find((r) => /\bvitest run\b/.test(r))!;
    expect(run).toContain("packages/db/test/transition.pg.test.ts packages/db/test/transition-fresh-equals-moved.pg.test.ts");
    expect(Object.keys(wf.jobs["transition-nightly-pg17"]!.services ?? {})).toEqual(["postgres-17"]);
    // The budget is judged once, on the first job's quiet runner: the leg after it does not ask for it again.
    const judges = Object.entries(wf.jobs).filter(([, j]) => "OHMAIL_BUDGET_MUST_JUDGE" in (j.env ?? {})).map(([id]) => id);
    expect(judges).toEqual(["search-budget"]);
    // A second server is held to its own twin: an image `db-17` does not run is refused by name, and so is a port.
    const absent = (p: string) => /^(IMAGE_TREE (webapp-build|proxy-e2e)|BUILD (suite|alone|sqlite)|TYPECHECK|DESKTOP|(IMAGE|PORTS) (rustfs|dovecot)|DOVECOT_CONF) /.test(p);
    const other = text.replace(/image: postgres:17\.6@sha256:[0-9a-f]{64}/, "image: postgres:17");
    expect(other).not.toBe(text);
    expect(workflowProblems(other, composeText).filter((p) => !absent(p))).toEqual([expect.stringMatching(/^IMAGE transition-nightly-pg17\.postgres-17 is postgres:17,/)]);
    const port = text.replace('ports: ["5434:5432"]', 'ports: ["5433:5432"]');
    expect(workflowProblems(port, composeText).filter((p) => !absent(p))).toEqual([expect.stringMatching(/^PORTS transition-nightly-pg17\.postgres-17 /)]);
    const stranger = text.replace("      postgres-17:\n", "      postgres-18:\n");
    expect(workflowProblems(stranger, composeText).filter((p) => !absent(p))).toEqual([expect.stringMatching(/^SERVICE transition-nightly-pg17\.postgres-18 has no twin/)]);
    // The database step runs scripts/lane-db.sh, which refuses any port but the box's unless the job names it.
    const unnamed = text.replace('      OHMAIL_LANE_DB_THROWAWAY_PORT: "5434"\n', "");
    expect(unnamed).not.toBe(text);
    expect(workflowProblems(unnamed, composeText).filter((p) => !absent(p))).toEqual([expect.stringMatching(/^LANE_PORT transition-nightly-pg17\.postgres-17: REFUSED: port 5434 /)]);
    const another = text.replace('      OHMAIL_LANE_DB_THROWAWAY_PORT: "5434"\n', '      OHMAIL_LANE_DB_THROWAWAY_PORT: "5435"\n');
    expect(workflowProblems(another, composeText).filter((p) => !absent(p))).toEqual([expect.stringMatching(/^LANE_PORT transition-nightly-pg17\.postgres-17: /)]);
  });

  it("refuses a vitest job without TF_REQUIRE_PG, a lane database made after the run, and the shared box", () => {
    const noRequire = workflowText.replace(/(\n {4}env:\n(?: {6}.*\n)*?) {6}TF_REQUIRE_PG: "1"\n/, "$1");
    expect(noRequire).not.toBe(workflowText);
    expect(workflowProblems(noRequire, composeText)).toEqual([expect.stringMatching(/^REQUIRE_PG suite /)]);

    const laneAfter = workflowText.replace("bash scripts/lane-db.sh \"$GITHUB_WORKSPACE\"\n\n      - name: Test shard",
      "echo no database yet\n\n      - name: Test shard").replace("--verify-report \"$SHARD\"", "--verify-report \"$SHARD\" && bash scripts/lane-db.sh \"$GITHUB_WORKSPACE\"");
    expect(laneAfter).not.toBe(workflowText);
    expect(workflowProblems(laneAfter, composeText)).toEqual([expect.stringMatching(/^LANE_DB suite /)]);

    const freeze = workflowText.replace('      TF_REQUIRE_PG: "1"\n', '      TF_REQUIRE_PG: "1"\n      OHMAIL_FREEZE: "1"\n');
    expect(workflowProblems(freeze, composeText)).toEqual([expect.stringMatching(/^FREEZE /)]);
  });

  it("refuses a service image or port that is not docker-compose.yml's", () => {
    const tag = workflowText.replace(/image: ghcr\.io\/trafficflowhq\/mirror-postgres:\S+\n/, "image: postgres:17\n");
    expect(tag).not.toBe(workflowText);
    expect(workflowProblems(tag, composeText)).toEqual([expect.stringMatching(/^IMAGE suite\.postgres is postgres:17/)]);
    const port = workflowText.replace('ports: ["3143:3143", "3025:3025"]', 'ports: ["3144:3143", "3025:3025"]');
    expect(workflowProblems(port, composeText)).toEqual([expect.stringMatching(/^PORTS suite\.greenmail /)]);
    const rustfs = workflowText.replace("-p 127.0.0.1:3902:9000", "-p 127.0.0.1:9000:9000");
    expect(workflowProblems(rustfs, composeText)).toEqual([expect.stringMatching(/^PORTS rustfs /)]);
  });

  it("refuses a workflow that grants more than contents: read, a job that sets its own, and an action not pinned to a commit", () => {
    const write = workflowText.replace("permissions:\n  contents: read\n", "permissions:\n  contents: write\n");
    expect(write).not.toBe(workflowText);
    expect(workflowProblems(write, composeText)).toEqual([expect.stringMatching(/^PERMISSIONS the workflow grants/)]);
    const widened = workflowText.replace("    name: suite · sqlite (${{ matrix.shard }}${{ matrix.own && ', own' || '' }})\n", "    name: suite · sqlite (${{ matrix.shard }}${{ matrix.own && ', own' || '' }})\n    permissions:\n      contents: write\n");
    expect(widened).not.toBe(workflowText);
    expect(workflowProblems(widened, composeText)).toEqual(["PERMISSIONS sqlite sets its own permissions"]);
    const tag = workflowText.replace(/actions\/setup-node@[0-9a-f]{40} # v7/, "actions/setup-node@v7");
    expect(tag).not.toBe(workflowText);
    expect(workflowProblems(tag, composeText)).toEqual([expect.stringMatching(/^PIN - uses: actions\/setup-node@v7 /)]);
    const bare = workflowText.replace(/(actions\/checkout@[0-9a-f]{40}) # v7/, "$1");
    expect(workflowProblems(bare, composeText)).toEqual([expect.stringMatching(/^PIN /)]);
  });

  it("refuses a GreenMail wait that reads only an open port, and a web build over the test directories", () => {
    const portOnly = workflowText.replace(/if \(exec 3<>\/dev\/tcp\/127\.0\.0\.1\/3143 && read -r -t 5 greeting <&3 && \[\[ "\$greeting" == "\* OK"\* \]\]\) 2>\/dev\/null; then/, "if (exec 3<>/dev/tcp/127.0.0.1/3143) 2>/dev/null; then");
    expect(portOnly).not.toBe(workflowText);
    expect(workflowProblems(portOnly, composeText)).toEqual([expect.stringMatching(/^GREETING suite /)]);
    const overTests = workflowText.replace("      - name: The tree the web image builds\n        run: find apps packages -path '*/node_modules' -prune -o -type d -name test -prune -exec rm -rf {} +\n\n", "");
    expect(overTests).not.toBe(workflowText);
    expect(workflowProblems(overTests, composeText)).toEqual(["IMAGE_TREE webapp-build builds the web app over test directories the image never sees"]);
  });

  it("reads the web image's drop set from its dockerignore, and refuses a job dropping another", () => {
    expect(imageDrops(dockerignoreText)).toEqual(["test"]);
    // A planted dockerignore that also drops a directory the checkout holds asks the jobs for it.
    expect(imageDrops(`${dockerignoreText}\n**/fixtures\n`)).toEqual(["fixtures", "test"]);
    expect(workflowProblems(workflowText, composeText, ["fixtures", "test"])).toEqual([
      "IMAGE_TREE webapp-build drops [test], the web image's context drops [fixtures, test]",
      "IMAGE_TREE proxy-e2e drops [test], the web image's context drops [fixtures, test]",
    ]);
    // A name no checkout holds is no drop a job owes.
    expect(imageDrops(`${dockerignoreText}\n**/no-such-directory-anywhere\n`)).toEqual(["test"]);
  });

  it("refuses a suite job without the build, a typecheck that drops tests or skips a half, and a desktop job off its own install", () => {
    const noBuild = workflowText.replace("      # tsc -b over the project graph: the tests that load a package's built output read this.\n      - name: The project build\n        run: npm run build\n\n", "");
    expect(noBuild).not.toBe(workflowText);
    expect(workflowProblems(noBuild, composeText)).toEqual(["BUILD suite runs vitest before npm run build"]);
    const dropping = workflowText.replace("        run: ./node_modules/.bin/tsc --noEmit -p apps/webapp/tsconfig.json",
      "        run: |\n          find apps packages -path '*/node_modules' -prune -o -type d -name test -prune -exec rm -rf {} +\n          ./node_modules/.bin/tsc --noEmit -p apps/webapp/tsconfig.json");
    expect(dropping).not.toBe(workflowText);
    expect(workflowProblems(dropping, composeText)).toEqual(["TYPECHECK the typecheck job drops test directories, and the web app's program reads its tests"]);
    const noWeb = workflowText.replace("        run: ./node_modules/.bin/tsc --noEmit -p apps/webapp/tsconfig.json", "        run: echo skipped");
    expect(workflowProblems(noWeb, composeText)).toEqual(["TYPECHECK the typecheck job does not compile the web app's program"]);
    const noWindow = workflowText.replace(`        run: ./node_modules/.bin/tsc --noEmit -p ${DESKTOP_WINDOW}`, "        run: echo skipped");
    expect(noWindow).not.toBe(workflowText);
    expect(workflowProblems(noWindow, composeText)).toEqual(["TYPECHECK the typecheck job does not compile the desktop window's sources"]);
    const rootOnly = workflowText.replace('        run: cd apps/desktop && bash "$GITHUB_WORKSPACE/.github/scripts/retry-infra.sh" npm-network -- npm ci --ignore-scripts --no-audit --no-fund', "        run: echo root tree only");
    expect(rootOnly).not.toBe(workflowText);
    expect(workflowProblems(rootOnly, composeText)).toEqual(["DESKTOP the desktop job runs vitest before it installs apps/desktop's own tree"]);
  });

  it("runs on pull requests, nightly and by hand — never on push, never on a merge queue", () => {
    expect(Object.keys(wf.on).sort()).toEqual(["pull_request", "schedule", "workflow_dispatch"]);
  });

  it("starts a pull request run when a draft is marked ready, besides opened, synchronize and reopened", () => {
    expect((wf.on.pull_request as { types?: string[] } | null)?.types).toEqual(["opened", "synchronize", "reopened", "ready_for_review"]);
  });

  it("names its checks so they never collide with the checks the public repository already requires", () => {
    const names = Object.values(wf.jobs).map((j) => j.name ?? "");
    for (const taken of ["every commit is signed off", "engine · typecheck · build", "engine-bearing UI · scan · smoke"]) {
      expect(names).not.toContain(taken);
    }
    expect(wf.jobs.suite.name).toBe("suite (${{ matrix.shard }}${{ matrix.own && ', own' || '' }})");
    // The repository's ruleset requires this check by its name: exactly "typecheck", chosen once.
    expect(wf.jobs.typecheck.name).toBe("typecheck");
    for (const [id, j] of Object.entries(wf.jobs)) if (id !== "typecheck") expect(j.name!.startsWith("suite"), id).toBe(true);
  });

  it("hands every shard's files to vitest through the map, and reads the report back", () => {
    const run = wf.jobs.suite.steps.map((s) => s.run ?? "").join("\n");
    expect(run).toContain("node test/support/ci-shards.mjs --shard \"$SHARD\"");
    expect(run).toContain("node test/support/ci-shards.mjs --verify-report \"$SHARD\"");
    expect(run).toContain("node test/support/ci-shards.mjs --needs-dovecot \"$SHARD\"");
  });

  it.each([
    ["12", "a", "self-hosted", "", true],
    ["12", "b", "self-hosted", "", true],
    ["11", "", "self-hosted", "", false],
    ["12", "b", "github-hosted", "", false],
    ["12", "", "self-hosted", "test/selected.test.ts", false],
  ] as const)("records resources for the full VM shard (shard %s, part %s, %s, selected files %s)", (shard, part, runner, files, diagnostic) => {
    const run = wf.jobs.suite.steps.find((s) => s.name?.startsWith("Test shard "))!.run!;
    const script = [
      'node() { printf "%s\\n" test/first.test.ts test/second.test.ts; }',
      'mkdir() { :; }',
      'awk() { printf "guest memory\\n"; }',
      'df() { printf "guest disk\\n"; }',
      'npx() { printf "arg=%s\\n" "$@"; }',
      run,
    ].join("\n");
    const output = execFileSync("bash", ["-c", script], {
      encoding: "utf8",
      env: { ...process.env, SHARD: shard, SHARD_PART: part, RUNNER_ENVIRONMENT: runner, FILES: files },
    });
    expect(output.includes("guest memory\n")).toBe(diagnostic);
    expect(output.includes("guest disk\n")).toBe(diagnostic);
    const args = output.split("\n").filter((line) => line.startsWith("arg=")).map((line) => line.slice(4));
    expect(args).toEqual([
      "vitest", "run", "--reporter=default", "--reporter=json", `--outputFile=build/ci-suite-${shard}${part}.json`,
      ...(files ? [files] : ["test/first.test.ts", "test/second.test.ts"]),
    ]);
  });

  it("splits the SQLite run by its own map, over the file set vitest lists for it, and reads each report back", () => {
    expect(wf.jobs.sqlite.name).toBe("suite · sqlite (${{ matrix.shard }}${{ matrix.own && ', own' || '' }})");
    const run = wf.jobs.sqlite.steps.map((s) => s.run ?? "").join("\n");
    expect(run).toContain("npx vitest list --config test/vitest.sqlite.config.ts --filesOnly --json=build/sqlite-files.json");
    expect(run).toContain("node test/support/ci-shards.mjs --sqlite-shard \"$SHARD\" build/sqlite-files.json");
    expect(run).toMatch(/npx vitest run --config test\/vitest\.sqlite\.config\.ts [^\n]*"\$\{files\[@\]\}"/);
    expect(run).toContain("node test/support/ci-shards.mjs --verify-sqlite-report \"$SHARD\" build/sqlite-files.json");
    const plan = wf.jobs.plan.steps.map((s) => s.run ?? "").join("\n");
    expect(plan).toContain("node test/support/ci-shards.mjs --sqlite-indexes");
  });

  it("stops a SQLite shard that has no file by name, before vitest could be handed an empty path", () => {
    /* The job reads the list with `list=$(…)` under `set -euo pipefail` and splits it with mapfile:
       an empty list would become one empty argument, which vitest reads as "every file". So the
       planner refuses an empty shard itself, and the step's errexit stops on that refusal. */
    const scratch = mkdtempSync(join(tmpdir(), "ohmail-sqlite-empty-"));
    try {
      const listPath = join(scratch, "files.json");
      writeFileSync(listPath, "[]\n");
      const step = join(scratch, "step.sh");
      const runText = wf.jobs.sqlite.steps.map((s) => s.run ?? "").find((r) => r.includes("--sqlite-shard"))!;
      const shardLine = runText.split("\n").find((l) => l.includes("--sqlite-shard"))!.trim();
      writeFileSync(step, [
        "set -euo pipefail",
        `cd ${JSON.stringify(ROOT)}`,
        shardLine.replace("build/sqlite-files.json", JSON.stringify(listPath)),
        'mapfile -t files <<< "$list"',
        'echo "REACHED ${#files[@]}"',
      ].join("\n"));
      let out = "";
      let rc = 0;
      try {
        out = execFileSync("bash", [step], { env: { ...process.env, SHARD: "1" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        const err = e as { status: number; stdout: string; stderr: string };
        rc = err.status;
        out = `${err.stdout}${err.stderr}`;
      }
      expect(out).not.toContain("REACHED");
      expect(rc).not.toBe(0);
      expect(out).toContain("sqlite shard 1 has no file to run");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("typechecks the phone app and its tests in the typecheck job", () => {
    const runs = wf.jobs.typecheck.steps.map((s) => s.run ?? "");
    expect(runs).toContain("npm run typecheck:mobile");
    expect(runs.indexOf("npm run build")).toBeLessThan(runs.indexOf("npm run typecheck:mobile"));
  });

  it("compiles in the typecheck job what the desktop's own typecheck compiles, but for the bundler's config", () => {
    const ts = createRequire(import.meta.url)("typescript") as typeof import("typescript");
    const program = (config: string) => {
      const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d: { messageText: unknown }) => { throw new Error(String(d.messageText)); } };
      const parsed = ts.getParsedCommandLineOfConfigFile(join(ROOT, config), {}, host)!;
      expect(parsed.errors, config).toEqual([]);
      return { roots: parsed.fileNames.map((f) => relative(ROOT, f).split("\\").join("/")).sort(), options: { ...parsed.options, configFilePath: "" } };
    };
    const whole = program("apps/desktop/tsconfig.json");
    const window = program(DESKTOP_WINDOW);
    // The root install lacks the config's plugin, and nothing else: every other root, and every option, is the package's.
    expect(window.roots).toEqual(whole.roots.filter((f) => f !== "apps/desktop/vite.config.ts"));
    expect(window.options).toEqual(whole.options);
    // The two answers to the host contract that live in this program.
    expect(window.roots).toEqual(expect.arrayContaining(["apps/desktop/src/host-contract.ts", "apps/paired-page/src/host.ts"]));
  });

  it("plans the alone jobs from the marker and refuses a list the shard map's own walk disagrees with", () => {
    const plan = wf.jobs.plan.steps.map((s) => s.run ?? "").join("\n");
    expect(plan).toContain(`git grep -l '${ALONE_MARKER}' -- ':(glob)apps/*/test/**' ':(glob)packages/*/test/**'`);
    expect(plan).toContain("node test/support/ci-shards.mjs --alone");
    expect(plan).toContain("node test/support/ci-shards.mjs --check");
  });
});

type PlanStep = Step & { id?: string; if?: string; "continue-on-error"?: boolean; "timeout-minutes"?: number; with?: Record<string, unknown> };
/** The plan job's line naming the merge it checked out: its head (HEAD^2) onto the base's tip (HEAD^1). */
const TESTED_RUN = 'echo "TESTED: merge of $(git rev-parse HEAD^2) onto $(git rev-parse HEAD^1)"';
type FullJob = Omit<Job, "steps"> & { if?: string; strategy?: { matrix?: Record<string, unknown> }; steps: PlanStep[]; "timeout-minutes"?: number };

/**
 * A PULL REQUEST'S SELECTED RUN (.github/scripts/ci-select.mjs). The plan job decides whole or selected,
 * and every job keeps its whole arm on the map verbs: a selected job gets its files through `env` only,
 * reads its report back against them, and uploads no durations. The three checks the ruleset requires run
 * on every pull request.
 */
function selectionProblems(text: string): string[] {
  const wf = yaml.load(text) as { jobs: Record<string, FullJob> };
  const problems: string[] = [];
  const plan = wf.jobs.plan!.steps;
  const at = (re: RegExp) => plan.findIndex((s) => re.test(s.run ?? ""));
  const checkout = plan.find((s) => (s.uses ?? "").startsWith("actions/checkout@"));
  if (checkout?.with?.["fetch-depth"] !== 2 || checkout?.with?.["persist-credentials"] !== false) problems.push("PLAN_CHECKOUT the plan does not check out the merge commit's parents without credentials");
  const scope = at(/node \.github\/scripts\/ci-select\.mjs scope\b/);
  // The merge this run tested, on a pull request alone and before it decides (a landing reads it).
  const tested = plan.findIndex((s) => (s.run ?? "").trim() === TESTED_RUN);
  if (tested < 0 || plan[tested]!.if !== "github.event_name == 'pull_request'" || !(plan.indexOf(checkout!) < tested && tested < scope)) {
    problems.push("PLAN_TESTED the plan does not say which merge it tested, on a pull request alone, before it decides");
  }
  const install = at(/npm ci\b/);
  const sel = at(/node \.github\/scripts\/ci-select\.mjs select\b/);
  const out = at(/node \.github\/scripts\/ci-select\.mjs outputs\b/);
  if (scope < 0 || sel < 0 || out < 0 || install < 0 || !(scope < install && install < sel && sel < out)) problems.push("PLAN_ORDER the plan does not run scope, install, select, outputs in that order");
  else {
    if (plan[scope]!["continue-on-error"] !== true || plan[sel]!["continue-on-error"] !== true || plan[install]!["continue-on-error"] !== true) problems.push("PLAN_FAULT a selector fault can fail the plan job");
    if (!plan[sel]!["timeout-minutes"]) problems.push("PLAN_FAULT the select step has no timeout of its own");
    for (const i of [install, sel]) if (plan[i]!.if !== "steps.scope.outputs.scope == 'selected'") problems.push(`PLAN_SCOPE "${plan[i]!.name}" runs on a whole run`);
    if (!/--indexes "\$shards"/.test(plan[out]!.run ?? "") || !/--select-outcome "\$SELECT"/.test(plan[out]!.run ?? "")) problems.push("PLAN_OUTPUTS the outputs step is not handed the whole run and the select outcome");
  }
  for (const id of ["suite", "alone", "sqlite"]) {
    const job = wf.jobs[id]!;
    const key = id === "alone" ? "alone" : id === "suite" ? "shards" : "sqlite";
    if (job.if !== `needs.plan.outputs.${key} != '[]'`) problems.push(`MATRIX ${id} does not skip an empty plan`);
  }
  for (const id of ["suite", "sqlite"]) {
    const job = wf.jobs[id]!;
    const key = id === "suite" ? "shards" : "sqlite";
    if (job.strategy?.matrix?.include !== `\${{ fromJSON(needs.plan.outputs.${key}) }}`) problems.push(`MATRIX ${id} does not take its jobs from the plan`);
    if (job.env?.FILES !== "${{ matrix.files }}") problems.push(`ENV_ONLY ${id} does not take its files through env`);
    const runs = job.steps.map((s) => s.run ?? "").join("\n");
    if (!runs.includes("--verify-list")) problems.push(`VERIFY ${id} does not read a selected report back`);
    for (const s of job.steps.filter((x) => (x.uses ?? "").startsWith("actions/upload-artifact@"))) {
      if (s.if !== "always() && env.FILES == ''") problems.push(`DURATIONS ${id} uploads a selected run's durations`);
    }
  }
  if (wf.jobs.suite!.env?.DOVECOT !== "${{ matrix.dovecot }}") problems.push("ENV_ONLY suite does not take Dovecot through env");
  for (const [id, job] of Object.entries(wf.jobs)) {
    for (const s of job.steps) if ((s.run ?? "").includes("${{")) problems.push(`ENV_ONLY ${id}: "${s.name ?? s.uses}" interpolates an expression into its run text`);
  }
  // A required check runs on every pull request that can merge: a draft cannot, and its push starts no job.
  const DRAFT_GUARD = "github.event.pull_request.draft != true";
  for (const id of ["plan", "typecheck", "webapp-build"]) {
    if (wf.jobs[id]!.if !== undefined && wf.jobs[id]!.if !== DRAFT_GUARD) problems.push(`REQUIRED ${id} does not run on every pull request`);
  }
  return problems;
}

describe("a pull request's selected run", () => {
  it("is admitted: the plan decides, every job keeps its whole arm, and the required checks always run", () => {
    expect(selectionProblems(workflowText)).toEqual([]);
    const wf = yaml.load(workflowText) as { jobs: Record<string, FullJob> };
    expect(wf.jobs.plan!["timeout-minutes"]).toBe(20);
    // The whole arms are the map's verbs (the files each job runs when no plan hands them any).
    const suite = wf.jobs.suite!.steps.map((s) => s.run ?? "").join("\n");
    expect(suite).toMatch(/if \[ -n "\$FILES" \]; then\n\s+list=\$FILES\n\s*else\n\s+list=\$\(node test\/support\/ci-shards\.mjs --shard "\$SHARD" "\$\{SHARD_PART:-\}"\)/);
    expect(suite).toContain("node test/support/ci-shards.mjs --needs-dovecot \"$SHARD\" \"$SHARD_PART\"");
  });

  it("refuses each planted fault by name", () => {
    const planted: Array<[string, string, RegExp]> = [
      ["credentials kept", workflowText.replace("          persist-credentials: false\n", ""), /^PLAN_CHECKOUT /],
      ["a select step that fails the plan", workflowText.replace("        id: select\n        if: steps.scope.outputs.scope == 'selected'\n        continue-on-error: true\n", "        id: select\n        if: steps.scope.outputs.scope == 'selected'\n"), /^PLAN_FAULT a selector fault/],
      ["install on a whole run", workflowText.replace("      - name: Install the locked dependency tree\n        if: steps.scope.outputs.scope == 'selected'\n", "      - name: Install the locked dependency tree\n"), /^PLAN_SCOPE /],
      ["a matrix of its own", workflowText.replace("include: ${{ fromJSON(needs.plan.outputs.sqlite) }}", "shard: ${{ fromJSON(needs.plan.outputs.sqlite) }}"), /^MATRIX sqlite does not take/],
      ["files in the run text", workflowText.replace("            list=$FILES\n", "            list=\"${{ matrix.files }}\"\n"), /^ENV_ONLY suite: /],
      ["a selected report not read back", workflowText.replace(/--verify-list "selected sqlite shard \$SHARD"/, "--verify-sqlite-report \"$SHARD\""), /^VERIFY sqlite /],
      ["selected durations uploaded", workflowText.replace("        if: always() && env.FILES == ''\n", "        if: always()\n"), /^DURATIONS suite /],
      ["a required check skipped", workflowText.replace("    name: typecheck\n    if: github.event.pull_request.draft != true\n", "    name: typecheck\n    if: needs.plan.outputs.shards != '[]'\n"), /^REQUIRED typecheck /],
      ["a required check skipped beside the draft guard", workflowText.replace("    name: typecheck\n    if: github.event.pull_request.draft != true\n", "    name: typecheck\n    if: github.event.pull_request.draft != true && needs.plan.outputs.shards != '[]'\n"), /^REQUIRED typecheck /],
      ["a draft guard against the string", workflowText.replace("    name: typecheck\n    if: github.event.pull_request.draft != true\n", "    name: typecheck\n    if: github.event.pull_request.draft != 'true'\n"), /^REQUIRED typecheck /],
    ];
    for (const [what, text, want] of planted) {
      expect(text, what).not.toBe(workflowText);
      expect(selectionProblems(text), what).toEqual([expect.stringMatching(want)]);
    }
  });

  it.each([
    [JSON.stringify({ suite: { "test/zero.test.ts": 0 }, sqlite: { "test/new.test.ts": 1 } }),
      ["UNMEASURED suite test/new.test.ts", "UNMEASURED suite test/zero.test.ts"]],
    ["{", ["timing data is unreadable"]],
  ] as const)("keeps timing warnings advisory for %s", (data, warnings) => {
    const root = mkdtempSync(join(tmpdir(), "ci-costs-"));
    try {
      const put = (path: string, text: string) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      };
      const script = "test/support/ci-shards.mjs";
      put(script, readFileSync(join(ROOT, script), "utf8"));
      put("test/support/ci-shards.json", JSON.stringify({ shards: Array.from({ length: SHARDS }, () => []) }));
      put("test/support/ci-shards-sqlite.json", JSON.stringify({
        shards: Array.from({ length: SQLITE_SHARDS }, () => []), seconds: Array(SQLITE_SHARDS).fill(0),
      }));
      put("test/new.test.ts", "");
      put("test/zero.test.ts", "");
      put("packages/p/test/alone.test.ts", ALONE_MARKER);
      put("apps/desktop/test/install.test.ts", DESKTOP_INSTALL_MARKER);
      put("test/support/ci-costs.json", data);
      const check = spawnSync(process.execPath, [join(root, script), "--check"], { encoding: "utf8" });
      expect(check.status).toBe(0);
      expect(check.stderr.trim().split("\n")).toEqual(warnings.map((warning) => `ci-shards: ${warning}`));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("omits costs that round to zero so the selector uses its fallback", () => {
    const name = join(ROOT, "test/ci-shards.test.ts");
    for (const endTime of [-1, 0, 0.4]) {
      const report = { testResults: [{ name, startTime: 0, endTime }] };
      const named = ["ci-suite-a.json", "ci-sqlite-a.json"].map((path) => ({ path, report }));
      expect(costsFrom(ROOT, named, "run")).toEqual({ measuredAt: "run", suite: {}, sqlite: {} });
    }
  });

  it("reads a selected report back against the handed list, and writes costs from a whole run's reports", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-shards-list-"));
    try {
      const files = testFiles(ROOT).filter((f) => f.startsWith("test/")).slice(0, 3);
      writeFileSync(join(dir, "list.txt"), `${files.join("\n")}\n`);
      const row = (f: string, prefix = ROOT) => ({ name: join(prefix, f), startTime: 0, endTime: 1 });
      writeFileSync(join(dir, "ok.json"), JSON.stringify({ testResults: files.map((f) => row(f)) }));
      writeFileSync(join(dir, "short.json"), JSON.stringify({ testResults: files.slice(1).map((f) => row(f)) }));
      const cli = (...args: string[]) => spawnSync(process.execPath, [join(ROOT, "test/support/ci-shards.mjs"), ...args], { encoding: "utf8" });
      expect(cli("--verify-list", "selected shard 0", join(dir, "list.txt"), join(dir, "ok.json")).status).toBe(0);
      const short = cli("--verify-list", "selected shard 0", join(dir, "list.txt"), join(dir, "short.json"));
      expect(short.status).toBe(1);
      expect(short.stderr).toContain(`ci-shards: MISSING ${files[0]} was handed to selected shard 0 and did not run`);
      expect(verifyList(files.slice(1), { testResults: files.map((f) => row(f)) }).extra).toEqual([files[0]]);
      // Costs: rows named by another checkout's path, read as this tree's files; sqlite reports apart.
      const runner = "/home/runner/_work/ohmail/ohmail";
      const suite = { testResults: [{ ...row(files[0]!, runner), startTime: 0, endTime: 2000 }, { ...row(files[1]!, runner), startTime: 2500, endTime: 3000 }, row("gone/x.test.ts", runner)] };
      const sqlite = { testResults: [{ ...row(files[2]!, runner), startTime: 0, endTime: 700 }] };
      const costs = costsFrom(ROOT, [{ path: "a/ci-suite-3.json", report: suite }, { path: "b/ci-sqlite-1.json", report: sqlite }], "123");
      expect(costs).toEqual({ measuredAt: "123", suite: { [files[0]!]: 2000, [files[1]!]: 1000 }, sqlite: { [files[2]!]: 700 } });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("the plan job says which merge it tested, on a pull request alone", () => {
    const wf = yaml.load(workflowText) as { jobs: Record<string, FullJob> };
    const step = wf.jobs.plan!.steps.find((s) => (s.run ?? "").trim() === TESTED_RUN);
    expect(step?.if).toBe("github.event_name == 'pull_request'");
    // Run on a merge commit as the job checks one out, it names the head and the base's tip.
    const dir = mkdtempSync(join(tmpdir(), "ci-shards-tested-"));
    try {
      const g = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();
      g("init", "-q", "-b", "next");
      writeFileSync(join(dir, "a.txt"), "a\n");
      g("add", "-A");
      g("commit", "-q", "-m", "base");
      g("checkout", "-q", "-b", "pr/x");
      writeFileSync(join(dir, "b.txt"), "b\n");
      g("add", "-A");
      g("commit", "-q", "-m", "head");
      const head = g("rev-parse", "HEAD");
      g("checkout", "-q", "next");
      writeFileSync(join(dir, "c.txt"), "c\n");
      g("add", "-A");
      g("commit", "-q", "-m", "next moved");
      const base = g("rev-parse", "HEAD");
      g("merge", "-q", "--no-ff", "-m", "merge", "pr/x");
      writeFileSync(join(dir, "step.sh"), `set -euo pipefail\n${step!.run}`);
      expect(execFileSync("bash", [join(dir, "step.sh")], { cwd: dir, encoding: "utf8" })).toBe(`TESTED: merge of ${head} onto ${base}\n`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    // The admission names it: gone, on every event, or after the scope is decided.
    const at = workflowText.indexOf(TESTED_RUN);
    const block = workflowText.slice(workflowText.lastIndexOf("\n      - ", at) + 1, workflowText.indexOf("\n", at) + 1);
    const planted: Array<[string, string]> = [
      ["no line", workflowText.replace(TESTED_RUN, 'echo "a merge"')],
      ["every event", workflowText.replace(block, block.replace("        if: github.event_name == 'pull_request'\n", ""))],
      ["after the scope", workflowText.replace(block, "").replace("      - name: Install the locked dependency tree\n", `${block}      - name: Install the locked dependency tree\n`)],
    ];
    for (const [what, text] of planted) {
      expect(text, what).not.toBe(workflowText);
      expect(selectionProblems(text), what).toEqual([expect.stringMatching(/^PLAN_TESTED /)]);
    }
  });
});

describe("the shard map of this tree", () => {
  const map = readMap(ROOT);
  const files = testFiles(ROOT);
  const alone = new Set(aloneFiles(ROOT, files));

  it("holds SHARDS shards and nothing stale, and was measured", () => {
    expect(map.shards).toHaveLength(SHARDS);
    expect(checkMap(ROOT, map)).toEqual([]);
    expect(map.measuredAt).toMatch(/^[0-9a-f]{40}$/);
  });

  it("runs every test file exactly once: in one shard, alone, or in the desktop job", async () => {
    const desktop = new Set((await import("./support/ci-shards.mjs")).desktopFiles(ROOT, files));
    const seen = new Map<string, number>();
    for (let n = 0; n < SHARDS; n++) for (const f of shardFiles(n, ROOT, map)) seen.set(f, (seen.get(f) ?? 0) + 1);
    expect([...seen].filter(([, c]) => c > 1)).toEqual([]);
    for (const f of [...alone, ...desktop]) expect(seen.has(f), `${f} runs alone or in the desktop job, and in a shard`).toBe(false);
    expect([...desktop].filter((f) => alone.has(f))).toEqual([]);
    expect(files.filter((f) => !seen.has(f) && !alone.has(f) && !desktop.has(f))).toEqual([]);
    expect(seen.size + alone.size + desktop.size).toBe(files.length);
    expect(files.length).toBeGreaterThan(1000);
  });

  it("finds the files that run alone by their marker, the deployment-wide pg twins among them", () => {
    for (const f of alone) expect(readFileSync(join(ROOT, f), "utf8")).toContain(ALONE_MARKER);
    expect([...alone]).toEqual(expect.arrayContaining([
      "packages/services/test/account-lifecycle-pass.pg.test.ts",
      "packages/services/test/unsubscribe-drain-cursor.pg.test.ts",
      "packages/services/test/unsubscribe-idempotency.pg.test.ts",
      "packages/services/test/unsubscribe-switch.pg.test.ts",
    ]));
  });

  it("packs every file that dials Dovecot into one shard, which is a shard that starts it", () => {
    expect(map.pins.dovecot.length).toBeGreaterThan(0);
    const holders = new Set(map.pins.dovecot.map((f) => map.shards.findIndex((s) => s.includes(f))));
    expect([...holders]).toHaveLength(1);
    const [n] = [...holders];
    expect(n).toBeGreaterThanOrEqual(0);
    expect(shardFiles(n, ROOT, map).some((f) => dovecotPinned(ROOT, f))).toBe(true);
    for (const f of map.pins.dovecot) expect(dovecotPinned(ROOT, f), `${f} is pinned and dials nothing`).toBe(true);
  });
});

describe("the map's two rules, on a planted tree", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ohmail-ci-shards-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const plant = (rel: string, text = "export {};\n") => {
    mkdirSync(dirname(join(scratch, rel)), { recursive: true });
    writeFileSync(join(scratch, rel), text);
  };
  for (let i = 0; i < SHARDS + 2; i++) plant(`packages/p/test/f${i}.test.ts`);
  plant("packages/p/test/twin.pg.test.ts", `// ${ALONE_MARKER}\n`);
  /* The private app's file, spelled in pieces: a published tree holds no such app, and the whole path would
     read as a citation of it. */
  const privateAppFile = ["apps", "admin", "test", "console.test.ts"].join("/");
  plant(privateAppFile);
  const map: ShardMap = { measuredAt: "0".repeat(40), shards: Array.from({ length: SHARDS }, (_, i) => [`packages/p/test/f${i}.test.ts`]), pins: { dovecot: [] } };

  it("runs a file no shard names in the shard its path hashes to, and nowhere else", () => {
    const planted = [`packages/p/test/f${SHARDS}.test.ts`, `packages/p/test/f${SHARDS + 1}.test.ts`];
    for (const f of planted) {
      const holders = [...Array(SHARDS).keys()].filter((n) => shardFiles(n, scratch, map).includes(f));
      expect(holders, f).toEqual([hashShard(f)]);
    }
    // The alone file and the private app's file run in no shard.
    for (let n = 0; n < SHARDS; n++) {
      expect(shardFiles(n, scratch, map)).not.toContain("packages/p/test/twin.pg.test.ts");
      expect(shardFiles(n, scratch, map)).not.toContain(privateAppFile);
    }
  });

  it("balances observed costs and still schedules unmeasured and future files once", () => {
    const normal = Array.from({ length: SHARDS - 1 }, (_, i) => `packages/p/test/f${i}.test.ts`);
    const pinned = ["packages/core/test/adapters/imap.first.test.ts", "packages/core/test/adapters/imap.second.test.ts"];
    for (const file of pinned) plant(file);
    const alone = "packages/p/test/twin.pg.test.ts";
    const desktop = "apps/desktop/test/desktop-install.test.ts";
    plant(desktop, `// ${DESKTOP_INSTALL_MARKER}`);
    const cost = new Map<string, number>(normal.map((file) => [file, 10_000]));
    cost.set(pinned[0]!, 6_000);
    cost.set(pinned[1]!, 4_000);
    cost.set(alone, 50_000);
    cost.set(desktop, 60_000);

    const { map: repacked, seconds } = pack(scratch, cost, "a".repeat(40));
    expect(seconds).toEqual(Array.from({ length: SHARDS }, () => 10));
    expect(repacked.pins.dovecot).toEqual(pinned);
    expect(repacked.shards).toContainEqual(pinned);
    expect(repacked.shards.flat().sort()).toEqual([...normal, ...pinned].sort());

    const future = "packages/p/test/future.test.ts";
    plant(future);
    const scheduled = repacked.shards.map((_, shard) => shardFiles(shard, scratch, repacked));
    expect(scheduled.flat().sort()).toEqual(testFiles(scratch).filter((file) => file !== alone && file !== desktop));
    for (const file of [`packages/p/test/f${SHARDS - 1}.test.ts`, future]) {
      const holders = scheduled.flatMap((files, shard) => files.includes(file) ? [shard] : []);
      expect(holders).toEqual([hashShard(file)]);
    }
  });

  it("refuses a mapped file that is gone, and a mapped file that runs alone", () => {
    expect(checkMap(scratch, map)).toEqual([]);
    const stale = { ...map, shards: map.shards.map((s, i) => (i === 3 ? [...s, "packages/p/test/gone.test.ts"] : s)) };
    expect(checkMap(scratch, stale)).toEqual(["STALE packages/p/test/gone.test.ts (shard 3) is not a test file in this tree"]);
    const aloneMapped = { ...map, shards: map.shards.map((s, i) => (i === 0 ? [...s, "packages/p/test/twin.pg.test.ts"] : s)) };
    expect(checkMap(scratch, aloneMapped)).toEqual([expect.stringMatching(/^ALONE packages\/p\/test\/twin\.pg\.test\.ts/)]);
  });

  it("reads a shard's report back: a file that did not run and a file nobody asked for both refuse", () => {
    const want = shardFiles(2, scratch, map);
    const row = (f: string) => ({ name: join(scratch, f), startTime: 0, endTime: 1 });
    expect(verifyReport(2, { testResults: want.map(row) }, scratch, map)).toEqual({ missing: [], extra: [], gated: [] });
    expect(verifyReport(2, { testResults: [] }, scratch, map).missing).toEqual(want);
    expect(verifyReport(2, { testResults: [...want, "packages/p/test/f0.test.ts"].map(row) }, scratch, map).extra)
      .toEqual(want.includes("packages/p/test/f0.test.ts") ? [] : ["packages/p/test/f0.test.ts"]);
  });

  it("runs the two parts of a split shard once each and verifies their reports separately", () => {
    const cli = join(ROOT, "test/support/ci-shards.mjs");
    const files = (shard: string, part: string) =>
      execFileSync(process.execPath, [cli, "--shard", shard, part], { encoding: "utf8" }).trim().split("\n");
    const a = files("12", "a");
    const b = files("12", "b");
    expect(a.length).toBeGreaterThan(1);
    expect(b.length).toBeGreaterThan(1);
    expect([...a, ...b].sort()).toEqual(shardFiles(12).sort());
    const report = { testResults: a.map((file) => ({ name: join(ROOT, file), startTime: 0, endTime: 1 })) };
    expect(verifyReport(12, report, ROOT, readMap(), "a")).toEqual({ missing: [], extra: [], gated: [] });
    expect(verifyReport(12, report, ROOT, readMap(), "b")).toEqual({ missing: b, extra: a, gated: [] });

    const browser = files("8", "a");
    const rest = files("8", "b");
    expect(browser).toEqual(["packages/app/test/states/write-discard-in-a-browser.test.ts"]);
    expect([...browser, ...rest].sort()).toEqual(shardFiles(8).sort());
    const browserReport = { testResults: browser.map((file) => ({ name: join(ROOT, file), startTime: 0, endTime: 1 })) };
    expect(verifyReport(8, browserReport, ROOT, readMap(), "a")).toEqual({ missing: [], extra: [], gated: [] });
    expect(verifyReport(8, browserReport, ROOT, readMap(), "b")).toEqual({ missing: rest, extra: browser, gated: [] });
  });

  /* A shard that ran a file as the service gate's stand-in measured nothing in it: every service a CI
   * job starts is required there, so a gate title in its report means one was missing. */
  it("refuses a report in which the service gate skipped a file, and passes one in which a file gated itself", () => {
    const want = shardFiles(2, scratch, map);
    const gate = `${SERVICE_GATE_PREFIX}GreenMail is not running at 127.0.0.1:3143 (ECONNREFUSED)`;
    const row = (f: string, titles: string[] = []) => ({
      name: join(scratch, f), startTime: 0, endTime: 1,
      assertionResults: [{ ancestorTitles: titles, title: "not run here", fullName: [...titles, "not run here"].join(" "), status: "skipped" }],
    });
    const gated = { testResults: want.map((f, i) => row(f, i === 0 ? [gate] : [])) };
    expect(verifyReport(2, gated, scratch, map)).toEqual({ missing: [], extra: [], gated: [`${want[0]}: ${gate}`] });
    const self = { testResults: want.map((f, i) => row(f, i === 0 ? ["a describe (SKIPPED: GreenMail is not running at 127.0.0.1:3143 (ECONNREFUSED))"] : [])) };
    expect(verifyReport(2, self, scratch, map).gated).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), "ci-shards-gated-"));
    try {
      const shard0 = shardFiles(0);
      const report = (titles: string[]) => ({ testResults: shard0.map((f, i) => ({ ...row(f, i === 0 ? titles : []), name: join(ROOT, f) })) });
      writeFileSync(join(dir, "clean.json"), JSON.stringify(report([])));
      writeFileSync(join(dir, "gated.json"), JSON.stringify(report([gate])));
      const cli = (file: string) => spawnSync(process.execPath, [join(ROOT, "test/support/ci-shards.mjs"), "--verify-report", "0", join(dir, file)], { encoding: "utf8" });
      expect(cli("clean.json").status).toBe(0);
      const refused = cli("gated.json");
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(`ci-shards: GATED ${shard0[0]}: ${gate}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("the SQLite shard map of this tree", () => {
  const map = readSqliteMap(ROOT);

  it("holds SQLITE_SHARDS shards, nothing stale and nothing twice, and was measured", () => {
    expect(map.shards).toHaveLength(SQLITE_SHARDS);
    expect(checkSqliteMap(ROOT, map)).toEqual([]);
    expect(map.measuredAt).toMatch(/^[0-9a-f]{40}$/);
  });

  it("was packed with every shard's measured time inside the budget, so a loaded runner still ends inside the job's bound", () => {
    expect(map.seconds).toHaveLength(SQLITE_SHARDS);
    for (const s of map.seconds ?? []) expect(s).toBeLessThanOrEqual(SQLITE_BUDGET_S);
  });

  it("runs every file of the sqlite project exactly once, and names no file outside it", async () => {
    const config = (await import("./vitest.sqlite.config.ts")).default as { test: { include: string[] } };
    const listed = [...config.test.include].sort();
    expect(listed.length).toBeGreaterThan(100);
    const seen = new Map<string, number>();
    for (let n = 0; n < SQLITE_SHARDS; n++) for (const f of sqliteShardFiles(n, listed, map)) seen.set(f, (seen.get(f) ?? 0) + 1);
    expect([...seen].filter(([, c]) => c > 1)).toEqual([]);
    expect(listed.filter((f) => !seen.has(f))).toEqual([]);
    expect(map.shards.flat().filter((f) => !listed.includes(f))).toEqual([]);
  });
});

describe("the SQLite map's rules, on a planted list", () => {
  const listed = Array.from({ length: SQLITE_SHARDS + 3 }, (_, i) => `packages/p/test/s${i}.test.ts`);
  const map: SqliteShardMap = {
    measuredAt: "0".repeat(40),
    shards: Array.from({ length: SQLITE_SHARDS }, (_, i) => [`packages/p/test/s${i}.test.ts`]),
  };

  it("runs a listed file no shard names in the shard its path hashes to, and a mapped file only while listed", () => {
    for (const f of listed.slice(SQLITE_SHARDS)) {
      const holders = [...Array(SQLITE_SHARDS).keys()].filter((n) => sqliteShardFiles(n, listed, map).includes(f));
      expect(holders, f).toEqual([hashShard(f, SQLITE_SHARDS)]);
    }
    const without0 = listed.filter((f) => f !== "packages/p/test/s0.test.ts");
    expect(sqliteShardFiles(0, without0, map)).not.toContain("packages/p/test/s0.test.ts");
  });

  it("reads a shard's report back: a file that did not run and a file nobody asked for both refuse", () => {
    const want = sqliteShardFiles(1, listed, map);
    const row = (f: string) => ({ name: join(ROOT, f), startTime: 0, endTime: 1 });
    expect(verifySqliteReport(1, listed, { testResults: want.map(row) }, ROOT, map)).toEqual({ missing: [], extra: [], gated: [] });
    const gate = `${SERVICE_GATE_PREFIX}Postgres is not running at localhost:5433 (ECONNREFUSED)`;
    const gated = { testResults: want.map((f, i) => ({ ...row(f), assertionResults: i === 0 ? [{ ancestorTitles: [gate], title: "not run here", status: "skipped" }] : [] })) };
    expect(verifySqliteReport(1, listed, gated, ROOT, map).gated).toEqual([`${want[0]}: ${gate}`]);
    expect(verifySqliteReport(1, listed, { testResults: [] }, ROOT, map).missing).toEqual(want);
    expect(verifySqliteReport(1, listed, { testResults: [...want, "packages/p/test/s0.test.ts"].map(row) }, ROOT, map).extra)
      .toEqual(["packages/p/test/s0.test.ts"]);
  });

  it("packs a run's reports named by the runner's checkout as this tree's files, and refuses a shard over the budget", () => {
    const files = testFiles(ROOT).filter((f) => f.startsWith("test/")).slice(0, SQLITE_SHARDS + 1);
    const runner = "/home/runner/actions-runner/_work/ohmail/ohmail";
    const long = (SQLITE_BUDGET_S + 60) * 1000;
    let t = 0;
    const testResults = files.map((f, i) => {
      const startTime = t;
      t += i === 0 ? long : 10_000;
      return { name: join(runner, f), startTime, endTime: t };
    });
    const { map: packed, seconds } = packSqlite(treeCosts(ROOT, [{ testResults: [...testResults, { name: join(runner, "gone/x.test.ts"), startTime: t, endTime: t + 1 }] }]), "1".repeat(40));
    expect(packed.shards.flat().sort()).toEqual([...files].sort());
    expect(packed.seconds).toEqual(seconds);
    expect(Math.max(...seconds)).toBe(SQLITE_BUDGET_S + 60);
    expect(checkSqliteMap(ROOT, packed)).toEqual([`OVER sqlite shard ${packed.shards.findIndex((s) => s.includes(files[0]!))} packs ${SQLITE_BUDGET_S + 60} s, over the ${SQLITE_BUDGET_S} s budget: raise SQLITE_SHARDS`]);
    const unmeasured: SqliteShardMap = { measuredAt: packed.measuredAt, shards: packed.shards };
    expect(checkSqliteMap(ROOT, unmeasured)).toEqual([`UNMEASURED the sqlite map records no seconds for its ${SQLITE_SHARDS} shards`]);
  });
});
