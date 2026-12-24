import { expect, it } from "vitest";
import { createLogger } from "@trafficflow/core";
import { sumRepeatedLines } from "../src/repeated-lines.js";

const MINUTE = 60_000;

/** The lines a logger writes, with a clock the case moves. */
function rig(everyMs: number) {
  const lines: Record<string, unknown>[] = [];
  const clock = { at: 0 };
  const plain = createLogger({ service: "worker", level: "info", sink: (line) => lines.push(JSON.parse(line)) });
  return { lines, clock, plain, log: sumRepeatedLines(plain, everyMs, () => clock.at) };
}

it("a mailbox at rest writes one line of a kind per span, which says how many it stands for", () => {
  const { lines, clock, log } = rig(10 * MINUTE);
  for (; clock.at < 60 * MINUTE; clock.at += 10_000) {
    for (const mailboxId of ["m1", "m2"]) {
      log.child({ accountId: "a1" }).info("mailbox_visit", { mailboxId, visitMs: 900, woken: false });
      log.info("imap_sync_turn", { mailboxId, distinctCreates: 0 });
      log.info("lease_permit_granted", { mailboxId, stamped: true });
    }
    log.info("cycle_phases", { rotationMs: 1800, tailMs: 40 });
    log.info("backfill_progress", { mailboxes: 2 });
  }
  expect(lines).toHaveLength(6 * (2 * 3 + 2));
  const visits = lines.filter((l) => l.event === "mailbox_visit" && l.mailboxId === "m1");
  expect(visits.map((l) => l.count)).toEqual([undefined, 60, 60, 60, 60, 60]);
  expect(lines.some((l) => "droppedFields" in l)).toBe(false);
});

it("news, a slow visit and every other line are written at once", () => {
  const { lines, log } = rig(10 * MINUTE);
  log.info("mailbox_visit", { mailboxId: "m1", visitMs: 900 });
  log.info("mailbox_visit", { mailboxId: "m1", visitMs: 900, woken: true });
  log.info("mailbox_visit", { mailboxId: "m1", visitMs: 271_000 });
  log.info("imap_sync_turn", { mailboxId: "m1", distinctCreates: 1 });
  log.info("imap_sync_turn", { mailboxId: "m1", distinctCreates: 2 });
  for (let i = 0; i < 3; i++) log.info("wake_admitted", { mailboxId: "m1" });
  for (let i = 0; i < 3; i++) log.error("mailbox_visit", { mailboxId: "m1" });
  expect(lines).toHaveLength(11);
});

it("without a span the logger is the host's own", () => {
  const { plain, log } = rig(0);
  expect(log).toBe(plain);
});
