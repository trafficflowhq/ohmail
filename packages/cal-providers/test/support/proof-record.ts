import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { ICLOUD_CALDAV_PLACE, PROVEN_REPEATS, type RepeatShape } from "../../src/repeat-shapes.js";
import { assertClean } from "./recorder.ts";
import { PROOF_CASES, type GoogleProofRecord, type ProofRecord } from "./repeat-proof.ts";
import type { Night } from "./night.ts";

export function checkAgreement(n: Night, shape: RepeatShape, agrees: boolean) {
  const place = n.profile === "icloud" ? ICLOUD_CALDAV_PLACE : n.profile;
  if (
    !n.fixture &&
    (place === "google" || place === ICLOUD_CALDAV_PLACE) &&
    !PROVEN_REPEATS[place]?.includes(shape)
  ) {
    n.unproven = true;
    return;
  }
  expect(agrees).toBe(true);
}

export function recordProof(
  record: ProofRecord | GoogleProofRecord,
  env: NodeJS.ProcessEnv,
  root = fileURLToPath(new URL("./fixtures/", import.meta.url)),
  accounts?: Night["accounts"],
) {
  if (env.OHCAL_REPEAT_PROOF_RECORD !== "1") return false;
  if (
    !["bench", "icloud", "google"].includes(record.server) ||
    record.cases.length !== PROOF_CASES.length ||
    !record.cases.every((c, i) => c.name === PROOF_CASES[i]?.name)
  )
    throw Error("incomplete proof");
  const json = JSON.stringify(record, null, 2) + "\n";
  assertClean(json);
  if (accounts && Object.values(accounts).some((s) => s.redactIn(json, "") !== json))
    throw Error("unsafe proof");
  const directory = join(root, record.server);
  mkdirSync(directory, { recursive: true });
  const file = join(directory, "repeat-proof.json");
  writeFileSync(file + ".tmp", json, { mode: 0o600, flush: true });
  renameSync(file + ".tmp", file);
  return true;
}
