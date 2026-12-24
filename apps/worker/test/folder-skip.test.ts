import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLogger } from "@trafficflow/core";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { startMeter } from "../src/cost-meter.js";
import { folderSkipPort } from "../src/start/folder-skip.js";

const CLOCK = Date.UTC(2027, 0, 5, 9);
let close: () => void;
let lines: Array<Record<string, unknown>>;
let logger: ReturnType<typeof createLogger>;
beforeEach(() => {
  vi.useFakeTimers({ now: CLOCK });
  lines = [];
  logger = createLogger({ service: "worker", level: "info", sink: (line) => lines.push(JSON.parse(line)) });
  close = startMeter(true, 60_000, logger);
});
afterEach(() => { close(); vi.useRealTimers(); });

const adapterAt = (host: string) => () => new ImapAdapter({ host, port: 993, secure: true, auth: { user: "one@fixture.invalid", pass: "x" } });
const port = (mode: "shadow" | "on", host = "imap.gmail.com", mailboxId: string = randomUUID()) =>
  folderSkipPort(mode, { mailboxId, accountId: randomUUID() }, adapterAt(host), logger);
const warned = () => lines.filter((line) => line.event === "folder_skip_missed");

it("reports each answer under its provider family, and nothing when no large mailbox was visited", () => {
  vi.advanceTimersByTime(60_000);
  expect(lines.at(-1)).not.toHaveProperty("large_mailbox_folders");
  const gmail = port("on");
  const icloud = port("on", "imap.mail.me.com");
  gmail.note("skipped");
  gmail.note("skipped");
  gmail.note("due");
  icloud.note("arrivals");
  vi.advanceTimersByTime(60_000);
  expect(lines.at(-1)).toMatchObject({
    event: "worker_cost_window", large_mailbox_folders: { gmail: { skipped: 2, due: 1 }, icloud: { arrivals: 1 } },
  });
  vi.advanceTimersByTime(60_000);
  expect(lines.at(-1)).not.toHaveProperty("large_mailbox_folders");
});

it("walks a mailbox in full for good once its server hid a change, and leaves the others alone", () => {
  const mailboxId = randomUUID();
  const before = port("on", "imap.fixture.invalid", mailboxId);
  const other = port("on");
  expect(before.mode()).toBe("on");
  before.note("missed");
  expect(before.mode()).toBe("shadow");
  expect(other.mode()).toBe("on");
  // A reconnect makes a new adapter and a new port; the mailbox stays distrusted, and what was read
  // when is not forgotten, or a connection that keeps breaking would put the full reads off for ever.
  expect(port("on", "imap.fixture.invalid", mailboxId).memory).toBe(before.memory);
  expect(other.memory).not.toBe(before.memory);
  expect(port("on", "imap.fixture.invalid", mailboxId).mode()).toBe("shadow");
  expect(warned()).toHaveLength(1);
  expect(warned()[0]).toMatchObject({ level: "warn", mailboxId, kind: "other", mode: "on" });
});

it("logs a shadow disagreement once an hour for a mailbox and counts every one", () => {
  const shadow = port("shadow");
  shadow.note("missed");
  shadow.note("missed");
  expect(warned()).toHaveLength(1);
  expect(shadow.mode()).toBe("shadow");
  vi.advanceTimersByTime(60_000);
  expect(lines.at(-1)).toMatchObject({ large_mailbox_folders: { gmail: { missed: 2 } } });
  vi.advanceTimersByTime(60 * 60_000);
  shadow.note("missed");
  expect(warned()).toHaveLength(2);
});

it("does not blame a change that only raced the walk or cannot be told", () => {
  const on = port("on");
  on.note("raced");
  on.note("unresolved");
  expect(on.mode()).toBe("on");
  expect(warned()).toHaveLength(0);
});
