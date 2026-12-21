import { createServer, type Socket } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import type { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { FolderWatchSlots, OwnWrites, startFolderWatch } from "../src/start/folder-watch.js";
import { meter, startMeter } from "../src/cost-meter.js";

/**
 * ONE PROCESS HOLDS AT MOST `TF_FOLDER_WATCH_MAX` LISTENING CONNECTIONS. A mailbox past the cap is
 * turned away and counted as `folder_watch_skipped` for as long as it stays attached, so shadow shows
 * the coverage gap; a slot is held from the watch's start to its close, redials included, and a freed
 * slot serves the next attach.
 */
const stops: Array<() => unknown> = [];
afterEach(async () => { for (const s of stops.splice(0).reverse()) await s(); vi.useRealTimers(); });

const eligible = {
  workerCapabilities: () => ({ notify: true, condstore: true }),
  isOrganizerRecordFolder: () => false,
} as unknown as ImapAdapter;
// Nothing listens on port 9 here: every dial fails at once and waits out its (long) redial delay.
const config = { host: "127.0.0.1", port: 9, secure: false, auth: { user: "fixture", pass: "fixture" } };
const scope = { noteWake: () => {}, kickCycle: () => {} };
const box = (mailboxId: string) => ({ mailboxId, adapter: eligible, config, writes: new OwnWrites() });
const tuning = { retryMs: 600_000, maxRetryMs: 600_000 };

it("turns the mailbox past the cap away, counts it while attached, and gives a freed slot to the next", async () => {
  const stop = startMeter(true, 0, undefined, 0, true);
  stops.push(stop);
  const slots = new FolderWatchSlots(2);
  const first = startFolderWatch(scope, "shadow", box("one"), slots, tuning)!;
  const second = startFolderWatch(scope, "shadow", box("two"), slots, tuning)!;
  const third = startFolderWatch(scope, "shadow", box("three"), slots, tuning)!;
  expect([first, second, third].every((close) => typeof close === "function")).toBe(true);
  expect(slots.held).toBe(2);
  expect(meter()!.window()).toMatchObject({ folder_watch_skipped: 1 });
  // The turned-away mailbox detaches: no longer a gap.
  await third();
  expect(meter()!.window()).toMatchObject({ folder_watch_skipped: 0 });
  // A watch closes; the next attach takes its slot.
  await first();
  expect(slots.held).toBe(1);
  const fourth = startFolderWatch(scope, "shadow", box("four"), slots, tuning)!;
  expect(slots.held).toBe(2);
  expect(meter()!.window()).toMatchObject({ folder_watch_skipped: 0 });
  await second();
  await fourth();
  expect(slots.held).toBe(0);
});

/** Just enough IMAP: NOTIFY is refused, or the listening connection's own capabilities lack it. */
async function refusingServer(how: "refused" | "unsupported") {
  const sockets = new Set<Socket>();
  const caps = how === "refused" ? "ENABLE NOTIFY CONDSTORE" : "ENABLE CONDSTORE";
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.write(`* OK [CAPABILITY ${caps}] fake\r\n`);
    let pending = "";
    socket.on("data", (chunk) => {
      pending += chunk.toString("latin1");
      let end: number;
      while ((end = pending.indexOf("\r\n")) >= 0) {
        const [tag, verb] = pending.slice(0, end).split(" ");
        pending = pending.slice(end + 2);
        if (!tag || !verb) continue;
        const command = verb.toUpperCase();
        if (command === "CAPABILITY") socket.write(`* CAPABILITY ${caps}\r\n`);
        if (command === "LOGOUT") socket.write("* BYE fake\r\n");
        socket.write(command === "NOTIFY" ? `${tag} NO [NOTIFICATIONOVERFLOW] not here\r\n`
          : `${tag} OK ${command === "LOGIN" ? `[CAPABILITY ${caps}] ` : ""}done\r\n`);
        if (command === "LOGOUT") socket.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  stops.push(() => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }));
  return (server.address() as { port: number }).port;
}

it.each(["refused", "unsupported"] as const)("gives the slot back when NOTIFY is %s, for the next attach", async (how) => {
  const stop = startMeter(true, 0, undefined, 0, true);
  stops.push(stop);
  const port = await refusingServer(how);
  const slots = new FolderWatchSlots(1);
  const first = startFolderWatch(scope, "on", { ...box("one"), config: { ...config, port } }, slots, tuning)!;
  stops.push(first);
  expect(slots.held).toBe(1);
  await vi.waitFor(() => expect(slots.held).toBe(0), { timeout: 5_000 });
  expect(meter()!.window()).toMatchObject({ [`folder_watch_${how}`]: 1, folder_watch_skipped: 0 });
  // The watch has ended for good; its mailbox stays attached, and the next one takes the slot.
  const second = startFolderWatch(scope, "on", box("two"), slots, tuning)!;
  stops.push(second);
  expect(slots.held).toBe(1);
  expect(meter()!.window()).toMatchObject({ folder_watch_skipped: 0 });
  await first();
  expect(slots.held).toBe(1);
});

it("takes no slot for a mailbox the watch does not apply to", () => {
  const slots = new FolderWatchSlots(1);
  const without = { ...eligible, workerCapabilities: () => ({ notify: false, condstore: true }) } as unknown as ImapAdapter;
  expect(startFolderWatch(scope, "on", { ...box("one"), adapter: without }, slots, tuning)).toBeUndefined();
  expect(startFolderWatch(scope, "off", box("two"), slots, tuning)).toBeUndefined();
  expect(slots.held).toBe(0);
});
