import { runInNewContext } from "node:vm";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_AUTH_CONFIG } from "@trafficflow/services";
import { KEY_RING_V1 } from "./support/key-ring-env.js";
import { publicPath, publicRel } from "./support/public-root.mjs";
import { evalIf, type IfContext } from "./support/workflow-if.js";
import { concurrencyFindings, concurrencyOf, concurrencyRuns } from "./workflows-under-pull-requests.test.js";

/**
 * THE SELF-HOST IMAGES BOOT, FROM THE TREE THEY ARE BUILT FROM, BEFORE ANYTHING PUBLISHES THEM.
 *
 * `.github/scripts/selfhost-smoke.sh` boots the self-host stack and runs deploy/selfhost/boot-smoke.mjs over it:
 * `--build` on a pull request (selfhost-smoke.yml) from images it builds under a run-scoped tag, `--staged` in
 * ghcr-images.yml's gate-boot over the images the release run staged. A service with `build:` and `image:` runs
 * whatever image of that name is local, and pulls the published one when none is, so a plain `up -d` boots the last
 * release and reads green on any tree. What must hold:
 *
 *   · the workflow runs on a full-build pull request, nightly and by dispatch, read-only, on hosted runners,
 *     superseded runs cancelled; a maintainer's ordinary pull request skips it;
 *   · the script builds (or requires) exactly the run's tag, starts with --no-build --pull never, and checks that the
 *     running containers are those images and that /health names the commit, before and after the smoke;
 *   · it refuses a published tag, an image that is neither ours nor pinned by digest, and never prints what it mints;
 *   · gate-boot boots the run's own commit, and runs the ceremony on the staged images after the stranger's boot.
 */
const yaml = createRequire(import.meta.url)("js-yaml") as { load(text: string): unknown };
type Step = { name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown>; if?: string };
type Job = { name?: string; if?: string; needs?: string | string[]; "runs-on"?: unknown; "timeout-minutes"?: number; permissions?: unknown; strategy?: unknown; steps?: Step[] };
type Workflow = { on?: Record<string, unknown>; permissions?: unknown; jobs?: Record<string, Job> };

const WF_TEXT = readFileSync(publicPath("github/workflows/selfhost-smoke.yml"), "utf8");
const IMAGES_TEXT = readFileSync(publicPath("github/workflows/ghcr-images.yml"), "utf8");
const SCRIPT = publicPath("github/scripts/selfhost-smoke.sh");
const DIR = publicPath("deploy/selfhost");
const COMPOSE_DIR = publicRel("deploy/selfhost");
const load = (t: string) => yaml.load(t) as Workflow;
const exec = (t: string) => t.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

const GATE = "boot-smoke";
const ctx = (event: string, result: string, selfhost: string): IfContext => ({
  "github.event_name": event, "needs.changes.result": result, "needs.changes.outputs.selfhost": selfhost,
});

/** What departs from the workflow's shape, one line each; [] when it holds. */
export function workflowFindings(text: string): string[] {
  const out: string[] = [];
  const wf = load(text);
  const triggers = Object.keys(wf.on ?? {});
  if (JSON.stringify(triggers) !== JSON.stringify(["pull_request", "workflow_dispatch", "schedule"])) out.push(`triggers: ${triggers.join(", ")}`);
  for (const [k, v] of Object.entries(wf.on ?? {})) if (v && typeof v === "object" && ("paths" in v || "paths-ignore" in v)) out.push(`${k} is path-filtered`);
  if (JSON.stringify(wf.permissions) !== JSON.stringify({ contents: "read" })) out.push(`permissions: ${JSON.stringify(wf.permissions)}`);
  for (const [id, j] of Object.entries(wf.jobs ?? {})) {
    if (j["runs-on"] !== "ubuntu-24.04") out.push(`${id} runs on ${JSON.stringify(j["runs-on"])}`);
    if (j.permissions !== undefined) out.push(`${id} has its own permissions`);
    if (j.strategy !== undefined) out.push(`${id} has a matrix`);
  }
  const body = exec(text);
  if (/\bsecrets\./.test(body)) out.push("reads a secret");
  if (/uses: actions\/cache[@/]/.test(body)) out.push("uses actions/cache");
  if (/docker\/login-action|packages:/.test(body)) out.push("logs in to a registry or asks for packages");
  const gate = wf.jobs?.[GATE];
  if (!gate) return [...out, `no ${GATE} job`];
  const runs = (c: IfContext, cancelled = false) => evalIf(String(gate.if ?? "true"), c, { cancelled });
  if (runs(ctx("pull_request", "skipped", ""))) out.push("runs on a maintainer's ordinary pull request (changes skipped)");
  if (!runs(ctx("schedule", "skipped", ""))) out.push("skips the nightly");
  if (runs(ctx("pull_request", "success", "false"))) out.push("runs on a pull request that changes nothing the images read");
  if (!runs(ctx("pull_request", "success", "true"))) out.push("skips a pull request that changes the images");
  if (!runs(ctx("pull_request", "failure", ""))) out.push("skips when changes failed");
  if (!runs(ctx("workflow_dispatch", "skipped", ""))) out.push("skips a dispatch");
  if (runs(ctx("pull_request", "success", "true"), true)) out.push("runs on a cancelled run");
  if (gate["timeout-minutes"] !== 45) out.push(`timeout ${gate["timeout-minutes"]}`);
  const smoke = (gate.steps ?? []).find((s) => /selfhost-smoke\.sh/.test(s.run ?? ""));
  if (!smoke) out.push("no step runs selfhost-smoke.sh");
  else {
    if (!/selfhost-smoke\.sh --build --dir deploy\/selfhost --tag "\$TAG" --commit "\$SHA"/.test(smoke.run!)) out.push(`the smoke step runs: ${smoke.run}`);
    if (smoke.env?.TAG !== "smoke-${{ github.run_id }}-${{ github.run_attempt }}") out.push(`TAG is ${smoke.env?.TAG}`);
    if (smoke.env?.SHA !== "${{ github.sha }}") out.push(`SHA is ${smoke.env?.SHA}`);
  }
  return out;
}

describe("selfhost-smoke.yml: full-build pull requests, the nightly and dispatch, read-only, hosted, bounded", () => {
  it("holds its shape", () => {
    expect(workflowFindings(WF_TEXT)).toEqual([]);
  });

  it("supersedes a pull request's earlier run and keeps any other", () => {
    expect(concurrencyFindings(concurrencyOf(WF_TEXT), "selfhost-smoke")).toEqual([]);
    expect(concurrencyRuns(concurrencyOf(WF_TEXT), "selfhost-smoke")).toEqual([]);
  });

  it("is watched failing on pull_request_target, a dropped !cancelled(), a self-hosted runner, a secret and a matrix", () => {
    expect(workflowFindings(WF_TEXT.replace(/^ {2}pull_request:$/m, "  pull_request_target:"))).toContain("triggers: pull_request_target, workflow_dispatch, schedule");
    expect(workflowFindings(WF_TEXT.replace("!cancelled() && ", ""))).toContain("runs on a cancelled run");
    expect(workflowFindings(WF_TEXT.replace("needs.changes.result != 'skipped' && ", ""))).toContain("runs on a maintainer's ordinary pull request (changes skipped)");
    expect(workflowFindings(WF_TEXT.replace("github.event_name == 'schedule' || ", ""))).toContain("skips the nightly");
    const boot = /\n {2}boot-smoke:\n(?: {4}.*\n)*? {4}runs-on: ubuntu-24\.04\n/;
    expect(boot.test(WF_TEXT), "the planting found no runs-on in boot-smoke").toBe(true);
    const hosted = WF_TEXT.replace(boot, (m) => m.replace("runs-on: ubuntu-24.04", "runs-on: [self-hosted, linux]"));
    expect(workflowFindings(hosted)).toContain('boot-smoke runs on ["self-hosted","linux"]');
    expect(workflowFindings(WF_TEXT.replace("SHA: ${{ github.sha }}", "SHA: ${{ secrets.X }}"))).toContain("reads a secret");
    expect(workflowFindings(WF_TEXT.replace("    timeout-minutes: 45\n", "    timeout-minutes: 45\n    strategy:\n      matrix:\n        a: [1, 2]\n")))
      .toContain("boot-smoke has a matrix");
    expect(workflowFindings(WF_TEXT.replace("--build --dir", "--staged --dir"))[0]).toMatch(/^the smoke step runs/);
  });
});

it("reads the hosted browser markers and authenticates the build and alert checks", () => {
  const source = readFileSync(join(DIR, "boot-smoke.mjs"), "utf8");
  const parser = source.slice(source.indexOf("function jarOf("), source.indexOf("async function post("));
  const jar = runInNewContext(parser + "\njarOf(input)", { input: { headers: {
    getSetCookie: () => ["csrf", "owner", "family"].map((name) => `__Host-tf_${name}=${name}; Path=/`),
  } } });
  expect([jar.csrf, jar.owner, jar.family]).toEqual(["csrf", "owner", "family"]);
  expect(source).toContain("TF_HEALTH_SECRET");
  expect(source).toContain("Object.keys(liveness)");
  expect(readFileSync(SCRIPT, "utf8")).toContain("TF_HEALTH_SECRET");
});

// ── The script, with docker and node stubbed ─────────────────────────────────────────────
const COMMIT = "c".repeat(40);
const OURS: Record<string, string> = { web: "ohmail-web", api: "ohmail-server", organizer: "ohmail-worker" };
const OTHERS: Record<string, string> = {
  proxy: "ghcr.io/trafficflowhq/mirror-caddy:2.10.2@sha256:" + "1".repeat(64),
  db: "ghcr.io/trafficflowhq/mirror-postgres:16.15@sha256:" + "2".repeat(64),
  rustfs: "ghcr.io/trafficflowhq/mirror-rustfs:1.0.1@sha256:" + "3".repeat(64),
  "rustfs-init": "ghcr.io/trafficflowhq/mirror-rustfs-rc:v0.1.36@sha256:" + "4".repeat(64),
  mailpit: "ghcr.io/trafficflowhq/mirror-mailpit:v1.24.2@sha256:" + "5".repeat(64),
  greenmail: "greenmail/standalone:2.1.3@sha256:" + "6".repeat(64),
};

/** A docker that answers the calls the script makes from canned files, and logs each one. */
const DOCKER_STUB = `#!/usr/bin/env bash
printf 'docker %s\\n' "$*" >> "$STUB_DIR/log"
a=" $* "
last=\${@: -1}
case "$a" in
  *" compose "*" config -q "*) exit 0 ;;
  *" compose "*" config --images "*) cat "$STUB_DIR/images"; exit 0 ;;
  *" compose "*" config --format json "*) cat "$STUB_DIR/config.json"; exit 0 ;;
  *" compose "*" build "*) exit 0 ;;
  *" compose "*" pull "*) if [ "$last" = "\${STUB_PULL_FAIL:-}" ]; then echo "pull denied" >&2; exit 1; fi; exit 0 ;;
  *" compose "*" up "*) exit 0 ;;
  *" compose "*" ps "*) echo "cid-$last"; exit 0 ;;
  *" compose "*" logs --no-color api "*) printf '%s\\n' "\${STUB_API_LOG:-api: listening}"; exit 0 ;;
  *" compose "*" logs "*) printf '%s\\n' "\${STUB_ALL_LOGS:-STUB-SERVICE-LOGS}"; exit 0 ;;
  " inspect --format {{.RestartCount}} "*) echo "\${STUB_RESTARTS:-0}"; exit 0 ;;
  *" compose "*" down "*) exit 0 ;;
  " inspect --format {{.Image}} "*) s=\${last#cid-}; if [ "$s" = "\${STUB_MISMATCH:-}" ]; then echo "sha256:published"; else echo "sha256:id-$s"; fi; exit 0 ;;
  " image inspect --format {{.Id}} "*)
    case "$last" in
      *"\${STUB_MISSING:-no-such-image}"*) echo "Error: No such image: $last" >&2; exit 1 ;;
      */ohmail-web:*) echo "sha256:id-web" ;;
      */ohmail-server:*) echo "sha256:id-api" ;;
      */ohmail-worker:*) echo "sha256:id-organizer" ;;
      *) exit 1 ;;
    esac
    exit 0 ;;
esac
echo "stub docker: unexpected call: $*" >&2
exit 99
`;
/** A node that runs the smoke as STUB_SMOKE_RC, and a curl that answers /health with STUB_HEALTH ("<version> <source>"). */
const NODE_STUB = `#!/usr/bin/env bash
printf 'node %s SMOKE_COMPOSE=%s SMOKE_ENV_FILE=%s\\n' "$*" "$SMOKE_COMPOSE" "$SMOKE_ENV_FILE" >> "$STUB_DIR/log"
printf 'handover %s %s\\n' "\${SMOKE_HANDOVER:-none}" "\${SMOKE_INVITES:-none}" >> "$STUB_DIR/log"
if [ -n "\${SMOKE_HANDOVER:-}" ]; then (umask 077; printf '{"origin":"http://localhost:3080","invites":["STUB-INVITE"]}\\n' > "$SMOKE_HANDOVER"); fi
echo "[11] the stub smoke"
exit "\${STUB_SMOKE_RC:-0}"
`;
const CURL_STUB = `#!/usr/bin/env bash
if [[ "$*" == *"-H @-"* ]]; then
  read -r scheme kind credential
  [[ "$scheme $kind" == "Authorization: Bearer" && \${#credential} -ge 24 ]] || exit 1
fi
printf 'curl %s\\n' "$*" >> "$STUB_DIR/log"
set -- \${STUB_HEALTH:-}
if [ $# -eq 2 ]; then printf '{"ok":true,"version":"%s","buildSource":"%s"}\\n' "$1" "$2"; else echo '{}'; fi
`;

/** An npx that logs the journeys' run and keeps a copy of the handover it was given, mode and all. */
const NPX_STUB = `#!/usr/bin/env bash
printf 'npx %s TF_JOURNEYS=%s\\n' "$*" "\${TF_JOURNEYS:-}" >> "$STUB_DIR/log"
echo 0 > "$TF_JOURNEYS_STACK.taken"
cp -p "$TF_JOURNEYS_STACK" "$STUB_DIR/handover.seen"
exit "\${STUB_JOURNEYS_RC:-0}"
`;

type Run = { status: number | null; out: string; log: string[]; env: string; dir: string };
function smoke(mode: "--build" | "--staged", tag: string, opts: { images?: string[]; env?: Record<string, string>; dir?: string; json?: Record<string, string>; journeys?: boolean } = {}): Run {
  const dir = mkdtempSync(join(tmpdir(), "selfhost-smoke-"));
  // The script's compose argv is whitespace-delimited. Use paths relative to its working directory.
  const runDir = relative(REPO, dir);
  const services: Record<string, string> = { ...OTHERS };
  for (const [svc, name] of Object.entries(OURS)) services[svc] = `ghcr.io/trafficflowhq/${name}:${tag}`;
  Object.assign(services, opts.json ?? {});
  writeFileSync(join(dir, "images"), `${(opts.images ?? Object.values(services)).join("\n")}\n`);
  writeFileSync(join(dir, "config.json"), JSON.stringify({ name: "ohmail-smoke", services: Object.fromEntries(Object.entries(services).map(([k, v]) => [k, { image: v }])) }));
  writeFileSync(join(dir, "log"), "");
  writeFileSync(join(dir, "docker"), DOCKER_STUB, { mode: 0o755 });
  writeFileSync(join(dir, "node"), NODE_STUB, { mode: 0o755 });
  writeFileSync(join(dir, "curl"), CURL_STUB, { mode: 0o755 });
  writeFileSync(join(dir, "npx"), NPX_STUB, { mode: 0o755 });
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, LC_ALL: "C", RUNNER_TEMP: runDir, STUB_DIR: dir,
    DOCKER: join(runDir, "docker"), NODE: join(dir, "node"), CURL: join(dir, "curl"), NPX: join(dir, "npx"), STUB_HEALTH: `${COMMIT} file`, ...opts.env,
  };
  const args = [SCRIPT, mode, "--dir", opts.dir ?? COMPOSE_DIR, "--tag", tag, "--commit", COMMIT, ...(opts.journeys ? ["--journeys"] : [])];
  const r = spawnSync("bash", args, { encoding: "utf8", env, cwd: REPO });
  const envFile = join(dir, "selfhost-smoke.env");
  let envText = "";
  try { envText = readFileSync(envFile, "utf8"); } catch { /* not minted */ }
  return { status: r.status, out: `${r.stdout}${r.stderr}`, log: readFileSync(join(dir, "log"), "utf8").split("\n").filter(Boolean), env: envText, dir };
}
const idx = (log: string[], re: RegExp) => log.findIndex((l) => re.test(l));
const REPO = fileURLToPath(new URL("..", import.meta.url));
const lastValue = (env: string, key: string) => [...env.matchAll(new RegExp(`^${key}=(.*)$`, "gm"))].pop()?.[1] ?? "";

describe("selfhost-smoke.sh boots exactly the images of this run and the commit they were built from", () => {
  it("passes bash -n", () => {
    const r = spawnSync("bash", ["-n", SCRIPT], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  });

  it("--build: config, build, the other services' pulls, up without build or pull, identity, smoke, /health, down", () => {
    const r = smoke("--build", "smoke-7-1");
    expect(r.status, r.out).toBe(0);
    const at = {
      config: idx(r.log, / config -q$/), build: idx(r.log, / build web api organizer$/), pull: idx(r.log, / pull /),
      up: idx(r.log, / up -d --no-build --pull never$/), identity: idx(r.log, /^docker inspect --format \{\{\.Image\}\} /),
      smoke: idx(r.log, /boot-smoke\.mjs SMOKE_COMPOSE=/), restarts: idx(r.log, /^docker inspect --format \{\{\.RestartCount\}\} cid-api$/),
      waits: idx(r.log, / logs --no-color api$/), health: idx(r.log, /^curl -fsS -H @- http:\/\/localhost:3080\/health$/), down: idx(r.log, / down -v$/),
    };
    for (const [k, v] of Object.entries(at)) expect(v, `${k} never ran:\n${r.log.join("\n")}`).toBeGreaterThanOrEqual(0);
    expect(Object.values(at), r.log.join("\n")).toEqual(Object.values(at).slice().sort((a, b) => a - b));
    expect(r.log.at(-1)).toMatch(/ down -v$/);
    const pulled = r.log.filter((l) => / compose .* pull /.test(l)).map((l) => l.split(" ").pop()).sort();
    expect(pulled).toEqual(Object.keys(OTHERS).sort());
    const compose = /SMOKE_COMPOSE=(.*) SMOKE_ENV_FILE=(.*)$/.exec(r.log[at.smoke]!)!;
    const runDir = relative(REPO, r.dir);
    const envFile = join(runDir, "selfhost-smoke.env");
    expect(compose[1]).toBe(`${join(runDir, "docker")} compose -f ${COMPOSE_DIR}/docker-compose.yml -f ${COMPOSE_DIR}/docker-compose.ci.yml --env-file ${envFile}`);
    expect(compose[2]).toBe(envFile);
    for (const svc of Object.keys(OURS)) expect(r.out).toContain(`identity: ${svc} runs ghcr.io/trafficflowhq/${OURS[svc]}:smoke-7-1 (sha256:id-${svc})`);
    expect(r.out).toContain(`identity: /health names ${COMMIT}, read from the build's file`);
  });

  it("mints the env file 0600 from the template and never prints a minted value", () => {
    const r = smoke("--build", "smoke-7-1");
    expect(r.status, r.out).toBe(0);
    expect(statSync(join(r.dir, "selfhost-smoke.env")).mode & 0o777).toBe(0o600);
    expect(r.env.startsWith(readFileSync(join(DIR, ".env.example"), "utf8"))).toBe(true);
    expect(lastValue(r.env, "OHMAIL_ORIGIN")).toBe("http://localhost:3080");
    expect(lastValue(r.env, "OHMAIL_PROJECT")).toBe("ohmail-smoke");
    expect(lastValue(r.env, "OHMAIL_MAIL_UI_PORT")).toBe("18025");
    expect(lastValue(r.env, "OHMAIL_IMAGE_TAG")).toBe("smoke-7-1");
    expect(lastValue(r.env, "OHMAIL_BUILD_VERSION")).toBe(COMMIT);
    expect(lastValue(r.env, KEY_RING_V1)).toMatch(/^[0-9a-f]{64}$/);
    expect(lastValue(r.env, "TF_ALERT_SECRET")).toMatch(/^[0-9a-f]{48}$/);
    expect(lastValue(r.env, "TF_ORGANIZER_INSTALL_ID")).toMatch(/^ohmail-selfhost:smoke-[0-9a-f]{12}$/);
    for (const key of ["POSTGRES_PASSWORD", "RUSTFS_ROOT_PASSWORD", KEY_RING_V1, "TF_ALERT_SECRET"]) {
      const v = lastValue(r.env, key);
      expect(v.length, key).toBeGreaterThanOrEqual(32);
      expect(r.out.includes(v), `${key} was printed`).toBe(false);
      expect(r.log.join("\n").includes(v), `${key} reached an argument`).toBe(false);
    }
  });

  it("--staged builds nothing and boots the staged images", () => {
    const r = smoke("--staged", "stage-0.28.1-99-arm64");
    expect(r.status, r.out).toBe(0);
    expect(r.log.filter((l) => / build /.test(l))).toEqual([]);
    expect(idx(r.log, /boot-smoke\.mjs/)).toBeGreaterThan(idx(r.log, / up -d --no-build --pull never$/));
  });

  it("--staged refuses a staged image the runner does not hold, before anything starts", () => {
    const r = smoke("--staged", "stage-0.28.1-99-arm64", { env: { STUB_MISSING: "ohmail-server" } });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("ghcr.io/trafficflowhq/ohmail-server:stage-0.28.1-99-arm64");
    expect(idx(r.log, / up /)).toBe(-1);
    expect(idx(r.log, /boot-smoke\.mjs/)).toBe(-1);
  });

  it("refuses a running api that is not the run's image, before the smoke, and names it", () => {
    const r = smoke("--build", "smoke-7-1", { env: { STUB_MISMATCH: "api" } });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/api runs sha256:published, not ghcr\.io\/trafficflowhq\/ohmail-server:smoke-7-1/);
    expect(idx(r.log, /boot-smoke\.mjs/)).toBe(-1);
    expect(r.log.at(-1)).toMatch(/ down -v$/);
  });

  it("a red smoke prints the stack's logs and still tears down", () => {
    const r = smoke("--build", "smoke-7-1", { env: { STUB_SMOKE_RC: "1" } });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("STUB-SERVICE-LOGS");
    expect(idx(r.log, / logs --no-color$/)).toBeGreaterThan(idx(r.log, /boot-smoke\.mjs/));
    expect(r.log.at(-1)).toMatch(/ down -v$/);
  });

  it("refuses an api that restarted, or waited for the database, during the slowed first start", () => {
    const restarted = smoke("--build", "smoke-7-1", { env: { STUB_RESTARTS: "3" } });
    expect(restarted.status).not.toBe(0);
    expect(restarted.out).toMatch(/the api restarted 3 time\(s\)/);
    expect(restarted.log.at(-1)).toMatch(/ down -v$/);
    const log = '{"event":"first_run_setup_token_minted"}\nSTUB-SETUP-TOKEN\n{"event":"boot_database_waiting"}\n{"event":"boot_database_waiting"}';
    const waited = smoke("--build", "smoke-7-1", { env: { STUB_API_LOG: log } });
    expect(waited.status).not.toBe(0);
    expect(waited.out).toMatch(/the api waited for the database 2 time\(s\)/);
    expect(waited.out, "the api's log is counted, never printed").not.toContain("STUB-SETUP-TOKEN");
    expect(waited.log.at(-1)).toMatch(/ down -v$/);
  });

  it("refuses an api whose /health names another commit, or a version that is not the build's file", () => {
    for (const health of [`${"d".repeat(40)} file`, `${COMMIT} variable`, ""]) {
      const r = smoke("--build", "smoke-7-1", { env: { STUB_HEALTH: health } });
      expect(r.status, health).not.toBe(0);
      expect(r.out).toMatch(/\/health names/);
      expect(r.log.at(-1)).toMatch(/ down -v$/);
    }
  });

  it("--journeys: boot-smoke hands over, the journeys run on the stack after every check, and the handover leaves with the run", () => {
    const r = smoke("--build", "smoke-7-1", { journeys: true });
    expect(r.status, r.out).toBe(0);
    const handover = join(r.dir, "selfhost-journeys.json");
    // One invite per account the stack's journeys make, under the product's own registration bound with room to spare.
    expect(r.log).toContain(`handover ${relative(REPO, handover)} ${DEFAULT_AUTH_CONFIG.maxRegistrationsPerWindow - 4}`);
    const journeys = idx(r.log, /^npx vitest run /);
    expect(journeys, r.log.join("\n")).toBeGreaterThan(idx(r.log, /^curl -fsS -H @- http:\/\/localhost:3080\/health$/));
    expect(journeys).toBeLessThan(idx(r.log, / down -v$/));
    expect(r.log[journeys]).toMatch(/^npx vitest run test\/journeys\/guards\.test\.ts test\/journeys\/journeys\/\S+\.journeys\.test\.ts .* TF_JOURNEYS=stack$/);
    expect(r.log[journeys], "a folder as the filter runs the whole suite").not.toMatch(/ test\/journeys( |$)/);
    const seen = JSON.parse(readFileSync(join(r.dir, "handover.seen"), "utf8")) as Record<string, unknown>;
    const runDir = relative(REPO, r.dir);
    const envFile = join(runDir, "selfhost-smoke.env");
    expect(seen).toEqual({
      origin: "http://localhost:3080", invites: ["STUB-INVITE"], commit: COMMIT, envFile,
      compose: [join(runDir, "docker"), "compose", "-f", `${COMPOSE_DIR}/docker-compose.yml`, "-f", `${COMPOSE_DIR}/docker-compose.ci.yml`, "--env-file", envFile],
    });
    expect(statSync(join(r.dir, "handover.seen")).mode & 0o777).toBe(0o600);
    expect(existsSync(handover), "the handover outlived the run").toBe(false);
    expect(existsSync(`${handover}.taken`), "the count of invites taken outlived the run").toBe(false);
    expect(r.out).not.toContain("STUB-INVITE");
    expect(r.out).toContain("selfhost-smoke: GREEN (build, smoke-7-1, journeys)");
  });

  it("without --journeys there is no handover and no journeys; a red journeys run is the run's red and still tears down", () => {
    const plain = smoke("--build", "smoke-7-1");
    expect(plain.status, plain.out).toBe(0);
    expect(plain.log).toContain("handover none none");
    expect(idx(plain.log, /^npx /)).toBe(-1);
    const red = smoke("--build", "smoke-7-1", { journeys: true, env: { STUB_JOURNEYS_RC: "1" } });
    expect(red.status).not.toBe(0);
    expect(red.out).toContain("the journeys on the stack are red");
    expect(red.log.at(-1)).toMatch(/ down -v$/);
    expect(existsSync(join(red.dir, "selfhost-journeys.json"))).toBe(false);
  });

  it("a red run prints the stack's logs without the first-run block or any line shaped like its token", () => {
    const token = "Zq7".repeat(11);
    const logs = [
      "db-1   | ready", "", "api-1  | ===== FIRST-RUN SETUP =====", "api-1  |   Open the setup page and paste:", `api-1  |     ${token}`,
      "api-1  | =====", ...Array.from({ length: 14 }, (_, i) => `web-1  | line ${i}`), `api-1  |     ${token.toLowerCase()}`, "STUB-SERVICE-LOGS",
    ].join("\n");
    const r = smoke("--build", "smoke-7-1", { env: { STUB_SMOKE_RC: "1", STUB_ALL_LOGS: logs } });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("STUB-SERVICE-LOGS");
    expect(r.out).toContain("db-1   | ready");
    expect(r.out).toContain("web-1  | line 13");
    expect(r.out).not.toContain(token);
    expect(r.out).not.toContain(token.toLowerCase());
    expect(r.out).not.toContain("FIRST-RUN SETUP");
  });

  it("boot-smoke refuses a handover off this machine's loopback, or of no count it can make, before it asks anything", () => {
    const dir = mkdtempSync(join(tmpdir(), "boot-smoke-handover-"));
    const run = (base: string, invites: string) => spawnSync(process.execPath, [join(DIR, "boot-smoke.mjs")], {
      encoding: "utf8", timeout: 20_000,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", SMOKE_BASE: base, SMOKE_HANDOVER: join(dir, "handover.json"), SMOKE_INVITES: invites, SMOKE_READY_TIMEOUT_MS: "1" },
    });
    const remote = run("https://mail.example.com", "3");
    expect(remote.status).toBe(1);
    expect(remote.stdout).toContain("SMOKE_HANDOVER is refused against mail.example.com");
    expect(remote.stdout).not.toContain("waiting for the stack");
    for (const invites of ["0", "21", "two"]) {
      const none = run("http://localhost:3080", invites);
      expect(none.status, invites).toBe(1);
      expect(none.stdout).toContain("SMOKE_INVITES must be a whole number from 1 to 20");
    }
    expect(existsSync(join(dir, "handover.json"))).toBe(false);
  });

  it("names the service and the image a pull could not fetch", () => {
    const r = smoke("--build", "smoke-7-1", { env: { STUB_PULL_FAIL: "rustfs" } });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain(`rustfs  ${OTHERS.rustfs}`);
    expect(idx(r.log, / up /)).toBe(-1);
  });

  it("refuses a published tag, the wrong namespace for its mode, and a path with whitespace, running nothing", () => {
    for (const [mode, tag] of [["--build", "0.28.0"], ["--build", "latest"], ["--build", "stage-0.28.1-1-amd64"], ["--staged", "smoke-7-1"], ["--staged", "0.28.0"]] as const) {
      const r = smoke(mode, tag);
      expect(r.status, `${mode} ${tag}`).not.toBe(0);
      expect(r.log, `${mode} ${tag}`).toEqual([]);
    }
    const spaced = smoke("--build", "smoke-7-1", { dir: `${COMPOSE_DIR}/with space` });
    expect(spaced.status).not.toBe(0);
    expect(spaced.out).toMatch(/whitespace/);
    expect(spaced.log).toEqual([]);
  });

  it("refuses an image that is neither ours nor pinned by digest, and an ohmail image under another tag", () => {
    const foreign = smoke("--build", "smoke-7-1", { json: { greenmail: "greenmail/standalone:2.1.3" } });
    expect(foreign.status).not.toBe(0);
    expect(foreign.out).toContain("greenmail/standalone:2.1.3");
    expect(idx(foreign.log, / build /)).toBe(-1);
    const published = smoke("--build", "smoke-7-1", { json: { web: "ghcr.io/trafficflowhq/ohmail-web:0.28.0" } });
    expect(published.status).not.toBe(0);
    expect(published.out).toContain("web is ghcr.io/trafficflowhq/ohmail-web:0.28.0");
    expect(idx(published.log, / build /)).toBe(-1);
  });
});

describe("the CI overlay builds what the stack runs, and names GreenMail by digest", () => {
  /* Compose's own `!override` tag is no YAML js-yaml reads; the value under it is a plain sequence. */
  const overlay = yaml.load(readFileSync(join(DIR, "docker-compose.ci.yml"), "utf8").replace(/ !override$/gm, "")) as { services: Record<string, { image?: string; build?: { args?: Record<string, string> }; volumes?: string[] }> };
  const root = yaml.load(readFileSync(publicPath("docker-compose.yml"), "utf8")) as { services: Record<string, { image?: string }> };

  it("GreenMail is the multi-arch index digest the root compose names", () => {
    expect(overlay.services.greenmail?.image).toBe("greenmail/standalone:2.1.3@sha256:d6db42a4fc258fec0948b1ae7b579fd06947cc92087c162ec0597972a6c36850");
    expect(overlay.services.greenmail?.image).toBe(root.services.greenmail?.image);
  });

  it("each of the three builds bakes the commit it is given", () => {
    for (const svc of ["web", "api", "organizer"]) {
      expect(overlay.services[svc]?.build?.args, svc).toEqual({ TF_BUILD_VERSION: "${OHMAIL_BUILD_VERSION:-}" });
    }
  });

  it("the db reads healthy only on its final TCP listener, and the overlay's db first start runs 6 s or more", () => {
    const base = yaml.load(readFileSync(join(DIR, "docker-compose.yml"), "utf8")) as { services: Record<string, { healthcheck?: Record<string, unknown> }> };
    expect(base.services.db?.healthcheck).toEqual({
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -p 5432 -U ohmail -d ohmail"], interval: "2s", timeout: "3s", retries: 30, start_period: "120s",
    });
    const init = (overlay.services.db?.volumes ?? []).map((v) => v.split(":")).filter(([, target]) => target!.startsWith("/docker-entrypoint-initdb.d/"));
    expect(init.map(([, , mode]) => mode)).toEqual(["ro"]);
    // Run as Postgres runs it, with a sleep that only records how long it was asked for.
    const bin = mkdtempSync(join(tmpdir(), "slow-db-init-"));
    writeFileSync(join(bin, "sleep"), '#!/bin/sh\nprintf %s "$1" > "$(dirname "$0")/asked"\n', { mode: 0o755 });
    const r = spawnSync("sh", [join(DIR, init[0]![0]!)], { encoding: "utf8", env: { PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` } });
    expect(r.status, r.stderr).toBe(0);
    expect(Number(readFileSync(join(bin, "asked"), "utf8"))).toBeGreaterThanOrEqual(6);
  });
});

// ── gate-boot in ghcr-images.yml ─────────────────────────────────────────────────────────
/** What departs from gate-boot's clone and ceremony, one line each; [] when they hold. */
export function gateFindings(text: string): string[] {
  const out: string[] = [];
  const job = load(text).jobs?.["gate-boot"];
  const steps = job?.steps ?? [];
  const at = (re: RegExp) => steps.findIndex((s) => re.test(s.name ?? ""));
  const clone = steps.find((s) => /git .*mirror/.test(s.run ?? ""));
  if (!clone) out.push("no step clones the mirror");
  else {
    if (/git clone/.test(clone.run!)) out.push("the mirror is a clone of main's head");
    if (!clone.run!.includes('git -C mirror fetch -q --depth 1 https://github.com/trafficflowhq/ohmail.git "$SHA"')) out.push("the mirror does not fetch $SHA");
    if (!/\[ "\$\(git -C mirror rev-parse HEAD\)" = "\$SHA" \]/.test(clone.run!)) out.push("the mirror's HEAD is not checked against $SHA");
    if (clone.env?.SHA !== "${{ github.sha }}") out.push(`the clone's SHA is ${clone.env?.SHA}`);
  }
  const boot = at(/^Boot cold from the staged images/);
  const down = at(/^Tear down the stranger's stack/);
  const ceremony = steps.findIndex((s) => /selfhost-smoke\.sh/.test(s.run ?? ""));
  const node = steps.findIndex((s) => String(s.uses ?? "").startsWith("actions/setup-node@"));
  if (boot < 0) out.push("the stranger's boot is gone");
  if (ceremony < 0) out.push("no step runs the ceremony");
  else {
    const s = steps[ceremony]!;
    if (s.run!.trim() !== 'bash mirror/.github/scripts/selfhost-smoke.sh --staged --dir mirror/deploy/selfhost --tag "$STAGE_TAG" --commit "$SHA"') out.push(`the ceremony runs: ${s.run!.trim()}`);
    if (s.env?.STAGE_TAG !== "stage-${{ needs.version.outputs.version }}-${{ github.run_id }}-${{ matrix.arch }}") out.push(`STAGE_TAG is ${s.env?.STAGE_TAG}`);
    if (s.env?.SHA !== "${{ github.sha }}") out.push(`the ceremony's SHA is ${s.env?.SHA}`);
    if (!(boot >= 0 && down > boot && ceremony > down)) out.push("the ceremony does not follow the stranger's boot and its teardown");
    if (node < 0 || node > ceremony) out.push("no pinned Node before the ceremony");
  }
  if (job?.["timeout-minutes"] !== 40) out.push(`timeout ${job?.["timeout-minutes"]}`);
  return out;
}

describe("gate-boot boots the run's own commit and runs the first-run ceremony on the staged images", () => {
  it("holds", () => {
    expect(gateFindings(IMAGES_TEXT)).toEqual([]);
  });

  it("is watched failing on main's head, a --build ceremony and a missing ceremony", () => {
    const head = IMAGES_TEXT.replace(/ {10}git init -q mirror\n(?: {10}.*\n)*? {10}\[ "\$\(git -C mirror rev-parse HEAD\)".*\n/,
      "          git clone --depth 1 https://github.com/trafficflowhq/ohmail.git mirror\n");
    expect(head).not.toBe(IMAGES_TEXT);
    expect(gateFindings(head)).toEqual(expect.arrayContaining(["the mirror is a clone of main's head", "the mirror does not fetch $SHA"]));
    const built = IMAGES_TEXT.replace("bash mirror/.github/scripts/selfhost-smoke.sh --staged", "bash mirror/.github/scripts/selfhost-smoke.sh --build");
    expect(built).not.toBe(IMAGES_TEXT);
    expect(gateFindings(built)[0]).toMatch(/^the ceremony runs: .*--build/);
    const gone = IMAGES_TEXT.replace(/ {6}- name: The first-run ceremony[^\n]*\n(?: {8}.*\n)+/, "");
    expect(gone).not.toBe(IMAGES_TEXT);
    expect(gateFindings(gone)).toContain("no step runs the ceremony");
  });
});
