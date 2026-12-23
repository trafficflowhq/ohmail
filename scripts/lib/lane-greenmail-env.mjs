/**
 * ONE GREENMAIL PER CHECKOUT, as the vitest setup file and the IMAP resolver read it. `<checkout>/.lane-greenmail.env`
 * names this checkout's own compose project and its four variables; when it exists it WINS over the
 * environment, like `.lane-db.env`. All four or none, and never the shared box's ports: a lane that
 * isolates its reads and delivers its sends into the shared box is worse than no lane.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const LANE_GREENMAIL_ENV_FILE = ".lane-greenmail.env";
export const LANE_GREENMAIL_PREFIX = "ohmail-gm-";
export const LANE_GREENMAIL_PROJECT_RE = /^ohmail-gm-[0-9a-f]{12}$/;
export const LANE_GREENMAIL_VARS = ["IMAP_HOST", "IMAP_PORT", "SMTP_HOST", "SMTP_PORT"];
/** The shared container's host ports, which a lane file may never name. */
export const SHARED_GREENMAIL_PORTS = new Set([3143, 3025]);

/** A project name this tool may create or tear down. The shared compose project is refused. */
export function assertLaneGreenmailProject(name) {
  if (!LANE_GREENMAIL_PROJECT_RE.test(String(name))) {
    throw new Error(`refusing to touch compose project "${name}": this tool creates and removes `
      + `${LANE_GREENMAIL_PREFIX}<12 hex> and nothing else — the shared GreenMail is not a lane's`);
  }
  return name;
}

/** A lane file's body, or a refusal naming what is wrong with it — an empty file included. */
export function parseLaneGreenmailEnv(text, where = LANE_GREENMAIL_ENV_FILE) {
  const kv = {};
  for (const line of String(text).split("\n")) {
    const t = line.trim();
    if (t === "" || t.startsWith("#")) continue;
    const m = /^([A-Z_]+)=(.*)$/.exec(t);
    if (m) kv[m[1]] = m[2].trim();
  }
  const project = kv.LANE_GREENMAIL_PROJECT;
  const missing = ["LANE_GREENMAIL_PROJECT", ...LANE_GREENMAIL_VARS].filter((k) => !kv[k]);
  if (missing.length > 0) {
    throw new Error(`${where} names ${missing.join(", ")} as nothing: a lane GreenMail sets all four `
      + "variables and its project, or none — run bash scripts/lane-greenmail.sh <checkout> again");
  }
  assertLaneGreenmailProject(project);
  const ports = { imap: Number(kv.IMAP_PORT), smtp: Number(kv.SMTP_PORT) };
  for (const [k, p] of Object.entries(ports)) {
    if (!Number.isInteger(p) || p <= 0 || p > 65535) throw new Error(`${where}: ${k.toUpperCase()}_PORT is not a port`);
    if (SHARED_GREENMAIL_PORTS.has(p)) {
      throw new Error(`${where}: ${k.toUpperCase()}_PORT ${p} is the SHARED GreenMail's port — a lane file `
        + "naming it runs unlocked against the box every checkout shares");
    }
  }
  return { project, vars: Object.fromEntries(LANE_GREENMAIL_VARS.map((k) => [k, kv[k]])) };
}

/** `<root>/.lane-greenmail.env` parsed, `null` when the checkout has none; a malformed one throws. */
export function readLaneGreenmail(root) {
  let text;
  try { text = readFileSync(join(root, LANE_GREENMAIL_ENV_FILE), "utf8"); } catch { return null; }
  return parseLaneGreenmailEnv(text, join(root, LANE_GREENMAIL_ENV_FILE));
}

/** The lane's four variables written into `env`, the lane WINNING. Returns the names it overrode. */
export function applyLaneGreenmail(env, lane) {
  if (lane === null) return [];
  const overrode = LANE_GREENMAIL_VARS.filter((k) => env[k] !== undefined && env[k] !== lane.vars[k]);
  for (const k of LANE_GREENMAIL_VARS) env[k] = lane.vars[k];
  return overrode;
}

/**
 * THE HOST AND PORTS A TEST DIALS: the lane file first, then the environment, then the shared box.
 * With a lane file the environment must already carry its values — the proof that the run's setup
 * applied it, so the files that read `process.env` directly dial the same server. A run whose config
 * lost `test/setup/lane-greenmail.ts` refuses here by name instead of reading half of its traffic
 * from the lane and half from the shared box.
 */
export function greenmailEndpoint(env, lane) {
  if (lane !== null) {
    const off = LANE_GREENMAIL_VARS.filter((k) => env[k] !== lane.vars[k]);
    if (off.length > 0) {
      throw new Error(`this checkout has its own GreenMail (${lane.project}) but ${off.join(", ")} in the `
        + "environment do not name it: the run did not apply test/setup/lane-greenmail.ts, so files "
        + "reading process.env would dial the shared box. Nothing was measured.");
    }
  }
  return {
    imapHost: env.IMAP_HOST ?? "127.0.0.1",
    imapPort: Number(env.IMAP_PORT ?? 3143),
    smtpHost: env.SMTP_HOST ?? "127.0.0.1",
    smtpPort: Number(env.SMTP_PORT ?? 3025),
    lane: lane === null ? null : lane.project,
  };
}
