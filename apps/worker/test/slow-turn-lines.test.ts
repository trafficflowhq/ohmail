import { expect, it } from "vitest";
import { createLogger } from "@trafficflow/core";
import { sumRepeatedLines } from "../src/repeated-lines.js";

const EVERY_MS = 600_000;

/** The lines a logger writes, with a clock the case moves. */
function rig() {
  const lines: Record<string, unknown>[] = [];
  const clock = { at: 0 };
  const plain = createLogger({ service: "worker", level: "info", sink: (line) => lines.push(JSON.parse(line)) });
  return { lines, clock, log: sumRepeatedLines(plain, EVERY_MS, () => clock.at) };
}

const projection = (l: Record<string, unknown>) => ({
  mailboxId: l.mailboxId, distinctCreates: l.distinctCreates,
  selectMs: l.selectMs, metadataMs: l.metadataMs, mimeMs: l.mimeMs, commitMs: l.commitMs,
});

it("six same-mailbox turns with four slow phases all reach the sink in order", () => {
  const { lines, log } = rig();
  const turns = [
    { distinctCreates: 0 },
    { distinctCreates: 0, selectMs: 30_000 },
    { distinctCreates: 0, metadataMs: 30_000 },
    { distinctCreates: 0, mimeMs: 31_000 },
    { distinctCreates: 0, commitMs: 32_000 },
    { distinctCreates: 1 },
  ];
  for (const fields of turns) log.info("imap_sync_turn", { mailboxId: "m1", ...fields });
  expect(lines.map(projection)).toEqual(turns.map((t) => projection({ mailboxId: "m1", ...t })));
});

it("a turn below the slow mark stays held behind the quiet window", () => {
  const { lines, clock, log } = rig();
  log.info("imap_sync_turn", { mailboxId: "m1", distinctCreates: 0 });
  log.info("imap_sync_turn", { mailboxId: "m1", distinctCreates: 0, selectMs: 29_999 });
  expect(lines).toHaveLength(1);
  clock.at = EVERY_MS;
  log.info("imap_sync_turn", { mailboxId: "m1", distinctCreates: 0 });
  expect(lines).toHaveLength(2);
  expect(lines[1]!.count).toBe(2);
});