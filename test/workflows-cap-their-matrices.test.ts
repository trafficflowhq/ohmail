import { hostedJobs, type IfContext, type RunEvent } from "./support/workflow-if.js";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { publicPath } from "./support/public-root.mjs";
import { evalIf, evalValue } from "./support/workflow-if.js";

/**
 * A MATRIX THAT RUNS ON EVERY PULL REQUEST HOLDS A BOUNDED SHARE OF THE HOSTED RUNNERS.
 *
 * The hosted runners are one pool for the whole organisation, and a single pull request's suite used to
 * take all of it: every shard of every matrix started at once. So each matrix in a workflow that runs on
 * a pull request, a merge group or a push to main says how many of its jobs run at a time
 * (`max-parallel`), and ci.yml's bounds are pinned: three suite shards, one file that runs alone, one
 * SQLite shard. Each bound follows the pool its plan job ran on (`runner.environment`): six on the
 * maintainers' own runners, where a job has a VM and services of its own and the supervisor starts at most
 * six, and the hosted share on GitHub's and on any pool it cannot read. (One at a time on the own runners,
 * the five SQLite shards alone were an hour of every whole run, however many VMs stood idle.)
 * A workflow that runs only on a tag or by hand (ghcr-images.yml) is the release's, and
 * keeps its matrices whole.
 * Whole to this census, that is: the pool is the organisation's, so ghcr-images.yml bounds its two itself (three
 * image builds and two boots at a time), held below with the hosted jobs each event starts.
 */
const yaml = createRequire(import.meta.url)("js-yaml") as { load(text: string): unknown };
type Workflow = {
  on?: Record<string, unknown> | null;
  jobs?: Record<string, { strategy?: { matrix?: unknown; "max-parallel"?: unknown }; outputs?: Record<string, string> }>;
};
/** The pools a run's plan job can report, the last one unread. */
const POOLS = ["self-hosted", "github-hosted", ""];
const DIR = publicPath("github/workflows");
const FILES = readdirSync(DIR).filter((f) => /\.ya?ml$/i.test(f)).sort();
const text = (f: string) => readFileSync(`${DIR}/${f}`, "utf8");

/** Does this `on:` run on every pull request, merge group or push to main? */
export function runsOnEveryChange(on: Record<string, unknown> | null | undefined): boolean {
  const keys = Object.keys(on ?? {});
  if (keys.some((k) => k === "pull_request" || k === "pull_request_target" || k === "merge_group")) return true;
  if (!keys.includes("push")) return false;
  const push = on!.push as Record<string, unknown> | null;
  if (!push || typeof push !== "object") return true;
  if (Array.isArray(push.branches)) return push.branches.some((b) => b === "main" || b === "*" || b === "**");
  if (Array.isArray(push["branches-ignore"])) return !push["branches-ignore"].includes("main");
  /* A push filtered on tags alone pushes no branch. */
  return !("tags" in push) && !("tags-ignore" in push);
}

/** Every matrix job of a workflow and its bound (undefined when it names none). */
export function matricesOf(t: string): Array<{ job: string; bound: unknown }> {
  const wf = yaml.load(t) as Workflow;
  return Object.entries(wf.jobs ?? {}).filter(([, j]) => j.strategy?.matrix !== undefined)
    .map(([job, j]) => ({ job, bound: j.strategy?.["max-parallel"] }));
}

/** A bound as each pool reads it: a number as written, an expression evaluated (undefined when it cannot be). */
export function boundPerPool(bound: unknown): unknown[] {
  if (typeof bound !== "string") return POOLS.map(() => bound);
  return POOLS.map((pool) => {
    try { return evalValue(bound, { "needs.plan.outputs.pool": pool }); } catch { return undefined; }
  });
}

/** The matrices that start every job at once, on any pool, in a workflow that runs on every change. */
export function unbounded(file: string, t: string): string[] {
  if (!runsOnEveryChange((yaml.load(t) as Workflow).on)) return [];
  return matricesOf(t).filter((m) => !boundPerPool(m.bound).every((b) => Number.isInteger(b) && (b as number) > 0))
    .map((m) => `${file}: ${m.job} starts its whole matrix at once`);
}

describe("the matrices share the hosted runners", () => {
  const ci = text("ci.yml"), images = text("ghcr-images.yml");

  it("every matrix that runs on a pull request or a push to main is bounded", () => {
    expect(FILES).toEqual(expect.arrayContaining(["android.yml", "build.yml", "ci.yml", "ghcr-images.yml"]));
    expect(FILES.flatMap((f) => unbounded(f, text(f)))).toEqual([]);
    /* The census has subjects: ci.yml's three matrices, and ghcr-images.yml's two, which it exempts. */
    const held = FILES.filter((f) => runsOnEveryChange((yaml.load(text(f)) as Workflow).on))
      .flatMap((f) => matricesOf(text(f)).map((m) => `${f}: ${m.job}`));
    expect(held).toEqual(["android.yml: apk", "ci.yml: suite", "ci.yml: alone", "ci.yml: sqlite"]);
    expect(matricesOf(images).map((m) => m.job)).toEqual(["build-push", "gate-boot"]);
  });

  it("ci.yml runs six of each matrix at a time on its own runners; on GitHub's three suite shards, one alone file and one SQLite shard", () => {
    const [suite, alone, sqlite] = matricesOf(ci);
    expect([suite!.job, alone!.job, sqlite!.job]).toEqual(["suite", "alone", "sqlite"]);
    expect([suite, alone, sqlite].map((m) => boundPerPool(m!.bound))).toEqual([[6, 3, 3], [6, 1, 1], [6, 1, 1]]);
    /* The pool is the plan job's own, as the runner reports it. */
    expect((yaml.load(ci) as Workflow).jobs?.plan?.outputs?.pool).toBe("${{ runner.environment }}");
  });

  it("each reading is watched failing", () => {
    const dropped = ci.replace("\n      max-parallel: ${{ needs.plan.outputs.pool == 'self-hosted' && 6 || 1 }}\n", "\n"); // the first of the two: alone's
    expect(dropped).not.toBe(ci);
    expect(unbounded("ci.yml", dropped)).toEqual(["ci.yml: alone starts its whole matrix at once"]);
    /* An expression bound is read for every pool: one that leaves a pool unbounded, or reads a context it is not given. */
    const suiteBound = /max-parallel: (\$\{\{ .+ \}\})\n/.exec(ci)?.[1];
    expect(suiteBound, "the suite's bound is no expression").toBeDefined();
    expect(unbounded("ci.yml", ci.replace(suiteBound!, "${{ needs.plan.outputs.pool == 'self-hosted' && 6 || 0 }}"))).toEqual(["ci.yml: suite starts its whole matrix at once"]);
    expect(unbounded("ci.yml", ci.replace(suiteBound!, "${{ vars.X == 'zorin' && 6 || 3 }}"))).toEqual(["ci.yml: suite starts its whole matrix at once"]);
    expect(unbounded("ci.yml", ci.replace(suiteBound!, "0"))).toEqual(["ci.yml: suite starts its whole matrix at once"]);
    expect(boundPerPool(suiteBound!.replace("'self-hosted'", "'github-hosted'"))).toEqual([3, 6, 3]);
    /* ghcr-images.yml on a pull request is held to the same bound. */
    const onPr = images.replace("\non:\n  push:\n", "\non:\n  pull_request:\n  push:\n").replace(/\n {6}max-parallel: \d+\n/g, "\n"); // its own bounds dropped
    expect(onPr).not.toBe(images);
    expect(unbounded("ghcr-images.yml", onPr)).toEqual([
      "ghcr-images.yml: build-push starts its whole matrix at once",
      "ghcr-images.yml: gate-boot starts its whole matrix at once",
    ]);
    expect(runsOnEveryChange({ push: { branches: ["main"] } })).toBe(true);
    expect(runsOnEveryChange({ push: null })).toBe(true);
    expect(runsOnEveryChange({ push: { tags: ["v*"] }, workflow_dispatch: null })).toBe(false);
    expect(runsOnEveryChange({ schedule: [{ cron: "0 0 * * *" }] })).toBe(false);
  });
});

/**
 * THE ORGANISATION'S HOSTED RUNNERS ARE ONE POOL, AND AN ORDINARY PULL REQUEST TAKES TWO JOBS OF IT.
 *
 * The pool (twenty jobs at once, five of them macOS) is shared with the organisation's other repositories, and each
 * push of a maintainer's pull request used to start fourteen hosted jobs, about two hours of runner time, while the
 * other repositories' runs queued (2026-10-26). So a maintainer's pull request runs ci.yml and build.yml's engine
 * pair on the maintainers' own runners and dco and guard on GitHub's; the platform builds, the APK and the self-host
 * smoke run on the batch branch, the release bump, a fork's or a bot's pull request, a tag, the nightly and a
 * dispatch. Each event's hosted jobs are read off the files (`hostedJobs`); each title carries the count.
 */
describe("the hosted jobs each event starts", () => {
  const parsed = (edit: (file: string, t: string) => string = (_f, t) => t) =>
    Object.fromEntries(FILES.map((f) => [f, yaml.load(edit(f, text(f)))]));
  const WORKFLOWS = parsed();
  const PLAN: IfContext = { "needs.plan.outputs.scope": "whole", "needs.plan.outputs.shards": '[{"shard":0},{"shard":1}]', "needs.plan.outputs.alone": '["a.test.ts"]', "needs.plan.outputs.sqlite": '[{"shard":0}]' };
  /** An event as the files' expressions read it: a maintainer started it, and a pull request is theirs, from a pr/ branch. */
  const at = (event: string, ref: string, extra: IfContext): IfContext => {
    const pr = event.startsWith("pull_request");
    return {
      "vars.OHMAIL_LINUX_RUNNER": "zorin", "github.repository": "trafficflowhq/ohmail", "github.event_name": event, "github.ref": ref,
      "github.actor": "a-maintainer", "github.triggering_actor": "a-maintainer", "github.head_ref": pr ? "pr/lane-x" : "",
      "github.event.pull_request.head.repo.full_name": pr ? "trafficflowhq/ohmail" : null,
      "github.event.pull_request.user.type": pr ? "User" : null, "github.event.pull_request.author_association": pr ? "OWNER" : null,
      "github.event.pull_request.draft": null, "github.base_ref": pr ? "main" : null, "github.event.action": null, "github.event.release.tag_name": "", "inputs.verify_only": null, "inputs.desktop_test_sha": event === "workflow_dispatch" ? "" : null,
      "needs.changes.outputs.desktop": "true", "needs.changes.outputs.android": "true", "needs.changes.outputs.selfhost": "true",
      "needs.version.outputs.promote_public": "yes",
      // The dispatch fixture represents a release the fence has accepted.
      "needs.fence.outputs.fence": "fenced",
      "github.run_attempt": "1",
      "inputs.play_operation": event === "workflow_dispatch" ? "none" : null,
      "inputs.app": event === "workflow_dispatch" ? "ohmail" : null,
      "vars.OHMAIL_BATCH_MAC": "", "vars.OHCAL_PLAY_UPLOAD": "", "github.event.deleted": false, "inputs.play_version_code": "", ...PLAN, ...extra,
    };
  };
  const hosted = (event: string, ref: string, more: Partial<RunEvent> = {}, extra: IfContext = {}, wfs = WORKFLOWS) =>
    hostedJobs(wfs, { event, ref, ctx: at(event, ref, { "github.event.action": more.action ?? null, ...extra }), ...more });
  /** One push of a pull request: its pull_request run and its pull_request_target run. */
  const push = (extra: IfContext = {}, wfs = WORKFLOWS) =>
    [...hosted("pull_request", "refs/pull/7/merge", {}, extra, wfs), ...hosted("pull_request_target", "refs/heads/main", {}, extra, wfs)];
  const nightly = (wfs = WORKFLOWS) => hosted("schedule", "refs/heads/main", { cron: "daily" }, {}, wfs);

  const QUICK = ["dco.yml: sign-off @ubuntu-24.04", "guard.yml: guard @ubuntu-24.04"];
  const APK = "android.yml: apk (ohmail) @ubuntu-24.04", CALENDAR = "android.yml: apk (ohcal) @ubuntu-24.04", SMOKE = "selfhost-smoke.yml: boot-smoke @ubuntu-24.04";
  /** The search budget, judged alone on a hosted runner of its own, in a workflow no hold cancels. */
  const BUDGET = "search-budget.yml: search-budget @ubuntu-24.04";
  /* The 2.0 transition on Postgres 17: one more job of the budget's workflow, after the budget. */
  const PG17 = "search-budget.yml: transition-nightly-pg17 @ubuntu-24.04";
  const ENGINE = ["build.yml: engine @ubuntu-24.04", "build.yml: engine-ui-smoke @ubuntu-24.04"];
  const DESKTOP = ["macos @macos-15", "macos-sign @macos-15", "windows @windows-latest", "linux @ubuntu-24.04", "linux-arm64 @ubuntu-24.04-arm",
    "linux-rpm-install @ubuntu-24.04", "linux-flatpak @ubuntu-24.04"].map((j) => `build.yml: ${j}`);
  const CI = ["plan", "suite (0)", "suite (1)", "alone (a.test.ts)", "sqlite (0)", "proxy-e2e", "webapp-build", "typecheck", "desktop"]
    .map((j) => `ci.yml: ${j} @ubuntu-24.04`);
  const FULL = ["android.yml: changes @ubuntu-24.04", APK, "build.yml: changes @ubuntu-24.04", ...DESKTOP,
    "selfhost-smoke.yml: changes @ubuntu-24.04", SMOKE, ...QUICK];
  const BATCH = { "github.head_ref": "pr/batch-0307" };
  const FORK = { "github.event.pull_request.head.repo.full_name": "someone/ohmail", "github.event.pull_request.author_association": "CONTRIBUTOR",
    "github.actor": "someone", "github.triggering_actor": "someone", "github.head_ref": "fix-x" };
  /** A pull request marked ready: its pull_request run and its pull_request_target run, both on ready_for_review. */
  const markedReady = (extra: IfContext = {}, wfs = WORKFLOWS) => [
    ...hosted("pull_request", "refs/pull/7/merge", { action: "ready_for_review" }, { ...extra, "github.event.pull_request.draft": false }, wfs),
    ...hosted("pull_request_target", `refs/heads/${extra["github.base_ref"] ?? "main"}`, { action: "ready_for_review" }, { ...extra, "github.event.pull_request.draft": false }, wfs)];

  it("marking a maintainer batch ready on next keeps its test and packaging work off hosted machines", () => {
    expect(markedReady({ ...BATCH, "github.base_ref": "next" })).toEqual(QUICK);
  });

  it("an ordinary maintainer pull request: 2 hosted jobs, dco and guard", () => {
    expect(push()).toEqual(QUICK);
  });

  it("an ordinary pull request that changes only tests: 2", () => {
    expect(push({ "needs.changes.outputs.desktop": "false", "needs.changes.outputs.android": "false", "needs.changes.outputs.selfhost": "false" })).toEqual(QUICK);
  });

  it("a lane whose branch starts like a bump's, pr/release-run-on-vms: 2", () => {
    expect(push({ "github.head_ref": "pr/release-run-on-vms" })).toEqual(QUICK);
  });

  it("the batch pr/batch-0307 and the release bump pr/release-0307-bump: 14 each, 2 of them macOS", () => {
    expect(push(BATCH)).toEqual(FULL);
    expect(push({ "github.head_ref": "pr/release-0307-bump" })).toEqual(FULL);
    expect(FULL.filter((j) => j.endsWith("@macos-15"))).toHaveLength(2);
  });

  it("the batch as a draft: 2, dco and guard; its engine pair on our runners is the landing's evidence", () => {
    expect(push({ ...BATCH, "github.event.pull_request.draft": true })).toEqual(QUICK);
    expect(push({ "github.head_ref": "pr/release-0307-bump", "github.event.pull_request.draft": true }), "the release bump as a draft").toEqual(FULL);
  });

  it("a pull request into main marked ready: an ordinary one 2, the batch 14, a fork's 25", () => {
    expect(markedReady()).toEqual(QUICK);
    expect(markedReady(BATCH)).toEqual(FULL);
    expect(markedReady(FORK)).toEqual(push(FORK));
  });

  it("a fork's pull request: 25, every job on GitHub's runners", () => {
    expect(push(FORK)).toEqual([...FULL.slice(0, 10), ...ENGINE, ...CI, ...FULL.slice(10)]);
  });

  it("an ordinary pull request while the switch reads hosted: 13, the routed jobs, dco and guard, no platform", () => {
    expect(push({ "vars.OHMAIL_LINUX_RUNNER": "hosted" })).toEqual([...ENGINE, ...CI, ...QUICK]);
  });

  it("a push to main: 0", () => {
    expect(hosted("push", "refs/heads/main")).toEqual([]);
  });

  it("a push to next: 10, every desktop package, both phone apps' packages and the job that asks for all of them", () => {
    expect(hosted("push", "refs/heads/next")).toEqual([APK, CALENDAR, ...DESKTOP, "build.yml: packaged @ubuntu-24.04"]);
  });

  it("a v* tag: 22, build.yml's 10 and ghcr-images.yml's 12", () => {
    expect(hosted("push", "refs/tags/v0.30.7")).toEqual([
      "build.yml: macos @macos-15", "build.yml: macos-sign @macos-15", "build.yml: macos-signed-check @macos-15", "build.yml: windows @windows-latest",
      "build.yml: linux @ubuntu-24.04", "build.yml: linux-arm64 @ubuntu-24.04-arm", "build.yml: linux-rpm-install @ubuntu-24.04",
      "build.yml: linux-flatpak @ubuntu-24.04", ...ENGINE,
      "ghcr-images.yml: version @ubuntu-24.04", "ghcr-images.yml: mirror-images @ubuntu-24.04",
      "ghcr-images.yml: build-push (ohmail-server, amd64, ubuntu-24.04, apps/server/Dockerfile) @ubuntu-24.04",
      "ghcr-images.yml: build-push (ohmail-server, arm64, ubuntu-24.04-arm, apps/server/Dockerfile) @ubuntu-24.04-arm",
      "ghcr-images.yml: build-push (ohmail-worker, amd64, ubuntu-24.04, apps/worker/Dockerfile.selfhost) @ubuntu-24.04",
      "ghcr-images.yml: build-push (ohmail-worker, arm64, ubuntu-24.04-arm, apps/worker/Dockerfile.selfhost) @ubuntu-24.04-arm",
      "ghcr-images.yml: build-push (ohmail-web, amd64, ubuntu-24.04, apps/webapp/Dockerfile) @ubuntu-24.04",
      "ghcr-images.yml: build-push (ohmail-web, arm64, ubuntu-24.04-arm, apps/webapp/Dockerfile) @ubuntu-24.04-arm",
      "ghcr-images.yml: gate-boot (amd64, ubuntu-24.04) @ubuntu-24.04", "ghcr-images.yml: gate-boot (arm64, ubuntu-24.04-arm) @ubuntu-24.04-arm",
      "ghcr-images.yml: gate-visibility @ubuntu-24.04", "ghcr-images.yml: promote @ubuntu-24.04",
    ]);
  });

  it("a v* tag run again: the Mac build and its signing ask the hosted Intel Macs, the shipped app still opens on Apple Silicon", () => {
    const macs = (attempt: string) => hosted("push", "refs/tags/v0.30.7", {}, { "github.run_attempt": attempt }).filter((j) => j.includes("@macos-"));
    const intel = ["build.yml: macos @macos-15-intel", "build.yml: macos-sign @macos-15-intel", "build.yml: macos-signed-check @macos-15"];
    expect(macs("2")).toEqual(intel);
    expect(macs("3")).toEqual(intel.map((j) => j.replace("-intel", "")));
  });

  it("an Android tag builds, signs, then uploads to Play in its protected environment", () => {
    const ref = "refs/tags/android-v2.0.0";
    expect(hosted("push", ref, {}, { "github.event.deleted": false })).toEqual([
      "android.yml: build @ubuntu-24.04", "android.yml: sign @ubuntu-24.04", "android.yml: play @ubuntu-24.04",
    ]);
    expect(hosted("push", ref, {}, { "github.event.deleted": true })).not.toContain("android.yml: play @ubuntu-24.04");
    const android = WORKFLOWS["android.yml"] as { jobs: { play: { environment: string; permissions: unknown } } };
    expect(android.jobs.play.environment).toBe("play-release");
    expect(android.jobs.play.permissions).toEqual({ contents: "read" });
  });

  it("produces an ohcal workflow artifact before Play upload is enabled", () => {
    const ref = "refs/tags/ohcal-android-v1.0.0";
    const build = ["android.yml: build @ubuntu-24.04", "android.yml: sign @ubuntu-24.04"];
    expect(hosted("push", ref)).toEqual(build);
    expect(hosted("push", ref, {}, { "vars.OHCAL_PLAY_UPLOAD": "true" })).toEqual([
      ...build, "android.yml: play @ubuntu-24.04",
    ]);
  });

  it("attaches and reads back GitHub release assets only on the ohmail signing path", () => {
    const workflow = WORKFLOWS["android.yml"] as { jobs: { sign: { steps: Array<{ name?: string; if?: string }> } } };
    for (const name of ["Attach to the release", "What was uploaded is what was signed"]) {
      const step = workflow.jobs.sign.steps.find((candidate) => candidate.name === name);
      expect(step, name).toBeDefined();
      const runs = (app: string) => evalIf(step?.if ?? "true", { "needs.build.outputs.app": app });
      expect(runs("ohmail"), name).toBe(true);
      expect(runs("ohcal"), name).toBe(false);
    }
  });

  it("only a dispatch on an Android tag can promote an existing version without rebuilding", () => {
    const input = { "inputs.play_version_code": "123" };
    const promotion = (ref: string, ctx: IfContext = input) =>
      hosted("workflow_dispatch", ref, {}, ctx).filter((job) => job.startsWith("android.yml:"));
    const ref = "refs/tags/android-v2.0.0";
    expect(promotion(ref)).toEqual(["android.yml: play @ubuntu-24.04"]);
    expect(promotion(ref, { "inputs.play_version_code": "" })).toEqual([
      "android.yml: build @ubuntu-24.04", "android.yml: sign @ubuntu-24.04",
    ]);
    expect(promotion(ref, { ...input, "github.repository": "fork/ohmail" })).toEqual([]);
    expect(promotion("refs/tags/v2.0.0")).toEqual([]);
    expect(promotion("refs/heads/next")).toEqual([APK, CALENDAR]);
  });

  it("the nightly: 12, every platform, both phone apps, the search budget judged, the 2.0 transition on Postgres 17 and the self-host smoke", () => {
    expect(nightly()).toEqual([APK, CALENDAR, ...DESKTOP, BUDGET, PG17, SMOKE]);
  });

  it("a dispatch on main: ci.yml starts no hosted job, a release's whole run never waits on the budget; search-budget.yml judges it", () => {
    const of = (file: string) => hosted("workflow_dispatch", "refs/heads/main").filter((j) => j.startsWith(`${file}:`));
    expect(of("ci.yml")).toEqual([]);
    expect(of("search-budget.yml")).toEqual([BUDGET, PG17]);
  });

  it("a desktop test dispatch starts only the Ubuntu test job in build.yml", () => {
    const jobs = hosted("workflow_dispatch", "refs/heads/next", {}, { "inputs.desktop_test_sha": "a".repeat(40) });
    expect(jobs.filter((j) => j.startsWith("build.yml:"))).toEqual(["build.yml: linux-desktop-tests @ubuntu-24.04"]);
  });

  it("the nightly preview: 0 on a dispatch on next and on a push to next; no pull request, tag or push to main starts it", () => {
    const of = (jobs: string[]) => jobs.filter((j) => j.startsWith("preview.yml:"));
    expect(of(hosted("workflow_dispatch", "refs/heads/next"))).toEqual([]);
    expect(of(hosted("push", "refs/heads/next"))).toEqual([]);
    for (const jobs of [push(), push(BATCH), hosted("push", "refs/heads/main"), hosted("push", "refs/tags/v0.30.7"), nightly()]) expect(of(jobs)).toEqual([]);
    /* THE CONTROL: with the switch on hosted the expression names GitHub's runner for the job. Its own first step
       refuses that runner (workflows-route-linux-jobs.test.ts), so the job that starts there builds nothing. */
    expect(of(hosted("workflow_dispatch", "refs/heads/next", {}, { "vars.OHMAIL_LINUX_RUNNER": "hosted" })))
      .toEqual(["preview.yml: desktop-preview-linux @ubuntu-24.04"]);
  });

  it("the weekly fresh-clone run: 11", () => {
    expect(hosted("schedule", "refs/heads/main", { cron: "weekly" })).toEqual([
      "linux-build @ubuntu-24.04", "linux-suite-1 @ubuntu-24.04", "linux-suite-2 @ubuntu-24.04", "macos-build @macos-latest",
      "macos-suite-1 @macos-latest", "macos-suite-2 @macos-latest", "windows-build @windows-latest", "windows-suite-1 @windows-latest",
      "windows-suite-2 @windows-latest", "windows-suite-3 @windows-latest", "windows-suite-4 @windows-latest",
    ].map((j) => `contributor.yml: ${j}`));
  });

  it("a release tag's images: three builds and two boots at a time", () => {
    expect(matricesOf(text("ghcr-images.yml"))).toEqual([{ job: "build-push", bound: 3 }, { job: "gate-boot", bound: 2 }]);
  });

  it("each count is watched failing", () => {
    const planted = (from: string, to: string, only?: string) => {
      const wfs = parsed((f, t) => (only === undefined || f === only ? t.replaceAll(from, to) : t));
      expect(JSON.stringify(wfs), `the planting changed nothing: ${from}`).not.toBe(JSON.stringify(WORKFLOWS));
      return wfs;
    };
    expect(push(BATCH, planted(" && !(startsWith(github.head_ref, 'pr/batch-') && (github.repository != 'trafficflowhq/ohmail' || github.base_ref != 'next' || github.event.action != 'ready_for_review') && github.event.pull_request.draft != true)", "")), "the batch clause dropped").toEqual(QUICK);
    expect(push({ ...BATCH, "github.event.pull_request.draft": true }, planted(" && github.event.pull_request.draft != true)", ")")), "the draft flag dropped").toEqual(FULL);
    expect(markedReady(BATCH, planted("    types: [opened, synchronize, reopened, ready_for_review]\n", "", "build.yml")), "build.yml's ready_for_review dropped")
      .toEqual([...FULL.slice(0, 2), ...FULL.slice(10)]);
    expect(push({}, planted("needs.changes.result != 'skipped' && ", "")), "a skipped `changes` read as unread").toEqual([APK, ...DESKTOP, SMOKE, ...QUICK]);
    expect(nightly(planted('  schedule:\n    - cron: "41 0 * * *"\n', "", "build.yml")), "build.yml's schedule dropped").toEqual([APK, CALENDAR, BUDGET, PG17, SMOKE]);
    expect(nightly(planted('  schedule:\n    - cron: "23 2 * * *"\n', "", "search-budget.yml")), "the budget's schedule dropped")
      .toEqual([APK, CALENDAR, ...DESKTOP, SMOKE]);
    expect(push({}, planted("\non:\n", "\non:\n  pull_request:\n", "search-budget.yml")), "the budget on every pull request").toEqual([BUDGET, PG17, ...QUICK]);
    expect(matricesOf(text("ghcr-images.yml").replace("      max-parallel: 3\n", ""))[0]).toEqual({ job: "build-push", bound: undefined });
  });
});

/**
 * THE SEARCH BUDGET IS JUDGED IN A WORKFLOW OF ITS OWN, WHICH NO HOLD CANCELS.
 *
 * The 100 ms search budget is judged only on a quiet hosted runner (OHMAIL_BUDGET_MUST_JUDGE=1). As a job of ci.yml's
 * nightly it went unjudged for days: the maintainers' land and release holds cancel every ci.yml and build.yml run,
 * the scheduled ones included. So it runs alone in search-budget.yml, nightly and by dispatch, and nowhere else.
 */
type Job = { name?: string; needs?: unknown; "runs-on"?: unknown; env?: Record<string, unknown>; steps?: Array<{ run?: unknown; env?: Record<string, unknown> }> };
/** The workflows the holds cancel runs of. */
export const HELD = ["build.yml", "ci.yml"];
const JUDGED = "packages/services/test/search-budget.pg.test.ts";

/** What is wrong with where the budget is judged, one line each; empty when it is judged alone, nightly, on a hosted runner. */
export function budgetFindings(wfs: Record<string, unknown>): string[] {
  const judges = (j: Job) => [j.env, ...(j.steps ?? []).map((s) => s.env)].some((e) => String(e?.OHMAIL_BUDGET_MUST_JUDGE) === "1");
  const homes = Object.entries(wfs).flatMap(([file, wf]) =>
    Object.entries((wf as { jobs?: Record<string, Job> }).jobs ?? {}).filter(([, j]) => judges(j)).map(([id, j]) => ({ file, id, job: j })));
  if (homes.length !== 1) return [`the budget is judged by ${homes.length} jobs: ${homes.map((h) => `${h.file}: ${h.id}`).join(", ") || "none"}`];
  const [{ file, id, job }] = homes as [{ file: string; id: string; job: Job }];
  const wf = wfs[file] as { on?: Record<string, unknown>; jobs: Record<string, Job> };
  const out: string[] = [];
  if (HELD.includes(file)) out.push(`${file}: the holds cancel the run that judges the budget`);
  /* A job that needs the budget's starts once it has been judged, never beside it: it shares the workflow, not the runner's quiet. */
  const others = Object.keys(wf.jobs).filter((j) => j !== id && ![wf.jobs[j]!.needs].flat().includes(id));
  if (others.length) out.push(`${file}: the budget shares its run with ${others.join(", ")}`);
  const triggers = Object.keys(wf.on ?? {}).sort();
  if (triggers.join() !== "schedule,workflow_dispatch") out.push(`${file}: starts on ${triggers.join(", ")}, not the nightly and a dispatch alone`);
  const daily = [wf.on?.schedule].flat().some((c) => /^\d+ \d+ \* \* \*$/.test(String((c as { cron?: unknown } | null)?.cron ?? "").trim()));
  if (!daily) out.push(`${file}: the budget is not judged nightly`);
  if (typeof job["runs-on"] !== "string" || /self-hosted|\$\{\{/.test(job["runs-on"])) out.push(`${file}: ${id} runs on ${JSON.stringify(job["runs-on"])}, not one hosted runner`);
  if (!(job.steps ?? []).some((s) => String(s.run ?? "").includes(JUDGED))) out.push(`${file}: ${id} runs no ${JUDGED}`);
  return out;
}

describe("the judged search budget", () => {
  const load = (edit: (file: string, t: string) => string = (_f, t) => t) =>
    Object.fromEntries(FILES.map((f) => [f, yaml.load(edit(f, text(f)))]));
  const WFS = load();
  const budget = WFS["search-budget.yml"] as { name?: string; on: Record<string, unknown>; jobs: Record<string, Job> };

  it("runs alone in search-budget.yml, on the nightly's hour and by dispatch, on a hosted runner of its own", () => {
    expect(budgetFindings(WFS)).toEqual([]);
    expect(Object.values(budget.jobs).map((j) => j.name)).toEqual(["suite · search budget · judged", "suite · 2.0 transition · Postgres 17"]);
    expect(Object.entries(budget.jobs).filter(([, j]) => j.needs === undefined).map(([id]) => id), "only the budget's job starts with the run").toEqual(["search-budget"]);
    const cronOf = (wf: unknown) => [(wf as { on: { schedule: unknown } }).on.schedule].flat().map((c) => (c as { cron: string }).cron);
    expect(cronOf(budget)).toEqual(cronOf(WFS["ci.yml"]));
    /* ci.yml's dispatch asks nothing of the budget any more. */
    const { inputs } = (WFS["ci.yml"] as { on: { workflow_dispatch: { inputs: Record<string, unknown> } } }).on.workflow_dispatch;
    expect(Object.keys(inputs).sort()).toEqual(["base_sha"]);
    expect(inputs.base_sha).toMatchObject({ type: "string", required: false });
  });

  it("each finding is watched failing", () => {
    const back = structuredClone(WFS) as Record<string, { jobs: Record<string, Job> }>;
    back["ci.yml"]!.jobs["search-budget"] = back["search-budget.yml"]!.jobs["search-budget"]!;
    delete back["search-budget.yml"];
    expect(budgetFindings(back), "back in ci.yml").toEqual(["ci.yml: the holds cancel the run that judges the budget",
      `ci.yml: the budget shares its run with ${Object.keys(back["ci.yml"]!.jobs).filter((j) => j !== "search-budget").join(", ")}`,
      "ci.yml: starts on pull_request, schedule, workflow_dispatch, not the nightly and a dispatch alone"]);
    const gone = structuredClone(WFS) as Record<string, unknown>;
    delete gone["search-budget.yml"];
    expect(budgetFindings(gone), "gone").toEqual(["the budget is judged by 0 jobs: none"]);
    expect(budgetFindings(load((f, t) => (f === "search-budget.yml" ? t.replace('  schedule:\n    - cron: "23 2 * * *"\n', "") : t))), "no schedule")
      .toEqual(["search-budget.yml: starts on workflow_dispatch, not the nightly and a dispatch alone", "search-budget.yml: the budget is not judged nightly"]);
    expect(budgetFindings(load((f, t) => (f === "search-budget.yml" ? t.replace("    needs: [search-budget]\n", "") : t))), "a job beside it")
      .toEqual(["search-budget.yml: the budget shares its run with transition-nightly-pg17"]);
    expect(budgetFindings(load((f, t) => (f === "search-budget.yml" ? t.replace("runs-on: ubuntu-24.04", 'runs-on: ["self-hosted", "ohmail-zorin"]') : t))), "on a pool VM")
      .toEqual(['search-budget.yml: search-budget runs on ["self-hosted","ohmail-zorin"], not one hosted runner']);
    expect(budgetFindings(load((f, t) => (f === "search-budget.yml" ? t.replaceAll(JUDGED, "packages/services/test/other.pg.test.ts") : t))), "another file")
      .toEqual([`search-budget.yml: search-budget runs no ${JUDGED}`]);
    expect(budgetFindings(load((f, t) => (f === "search-budget.yml" ? t.replace('OHMAIL_BUDGET_MUST_JUDGE: "1"', 'OHMAIL_BUDGET_MUST_JUDGE: "0"') : t))), "not judged")
      .toEqual(["the budget is judged by 0 jobs: none"]);
  });
});

// Artifact storage is shared across the same repositories as the hosted runners.
type Step = { uses?: string; if?: string; with?: { name?: string; "retention-days"?: unknown } };
const tag = "startsWith(github.ref, 'refs/tags/v')";
const shared = "${{ startsWith(github.ref, 'refs/tags/v') && 7 || 1 }}";

function uploads(file: string) {
  const workflow = yaml.load(text(file)) as { jobs: Record<string, { steps?: Step[] }> };
  return Object.entries(workflow.jobs).flatMap(([job, { steps }]) =>
    (steps ?? [])
      .filter((step) => /^actions\/upload-artifact@/i.test(step.uses ?? ""))
      .map((step) => ({ job, step })),
  );
}

it("bounds every artifact's lifetime and reserves week-long builds for releases", () => {
  const problems: string[] = [];
  let count = 0;
  for (const file of FILES) {
    for (const { job, step } of uploads(file)) {
      count++;
      const days = step.with?.["retention-days"];
      const android = file === "android.yml" && ["build", "sign"].includes(job);
      const desktop = file === "build.yml" && step.if === tag;
      if (days === 1 || (days === 7 && (android || desktop)) || (file === "build.yml" && days === shared))
        continue;
      problems.push(`${file} / ${job} / ${step.with?.name ?? "unnamed"}: retention-days ${days ?? "missing"}`);
    }
  }
  expect(count).toBeGreaterThan(0);
  expect(problems).toEqual([]);
});

it("passes only the two packages needed by other desktop jobs on a pull request", () => {
  const handoffs: string[] = [];
  const installers: string[] = [];
  for (const { step } of uploads("build.yml")) {
    const name = step.with?.name?.split("-$")[0] ?? "";
    if (name === "visual-tour" || /^(perf-smoke|launch-check)-/.test(name)) continue;
    if (step.if === tag) {
      expect(step.with?.["retention-days"]).toBe(7);
      installers.push(name);
    } else {
      handoffs.push(name);
      expect(step.if).toBeUndefined();
      expect(step.with?.["retention-days"]).toBe(shared);
    }
  }
  expect(handoffs.sort()).toEqual(["ohmail-macos-unsigned", "ohmail-rpm"]);
  expect(installers).toHaveLength(8);
});

it("keeps visual evidence on failure and offers the debug phone download on request", () => {
  const conditions: Record<string, string | undefined> = {};
  for (const file of ["build.yml", "ci.yml", "android.yml"]) {
    for (const { step } of uploads(file)) {
      const name = step.with?.name;
      if (name === "visual-tour" || name?.includes("-android-debug-"))
        conditions[file + "/" + name] = step.if;
    }
  }
  expect(conditions).toEqual({
    "build.yml/visual-tour": "failure()",
    "ci.yml/visual-tour": "failure()",
    "android.yml/${{ matrix.app }}-android-debug-signed": "github.event_name == 'workflow_dispatch'",
    "android.yml/${{ matrix.app }}-android-debug-mapping": "github.event_name == 'workflow_dispatch'",
  });
});
