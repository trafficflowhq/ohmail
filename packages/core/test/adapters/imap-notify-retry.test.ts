import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { FolderWatch, folderRetryDelay } from "../../src/adapters/imap-notify.js";

/**
 * THE FOLDER WATCH'S REDIAL. Many watches lose one server together (a restart, a proxy cut), so the
 * delay is jittered rather than the same doubling marks for every mailbox. And a server that accepts
 * NOTIFY and then drops the connection (a per-address limit, an idle cut) must keep doubling the
 * delay: the failure count is forgiven only after a connection stayed up for a while.
 */
describe("the redial delay", () => {
  it("doubles from the first delay, spreads each step over half to one and a half of it, and never passes the most", () => {
    expect(folderRetryDelay(0, () => 0, 1_000, 60_000)).toBe(500);
    expect(folderRetryDelay(0, () => 0.5, 1_000, 60_000)).toBe(1_000);
    expect(folderRetryDelay(3, () => 0.5, 1_000, 60_000)).toBe(8_000);
    expect(folderRetryDelay(3, () => 0.999, 1_000, 60_000)).toBe(11_992);
    expect(folderRetryDelay(40, () => 0.999, 1_000, 60_000)).toBe(60_000);
    expect(folderRetryDelay(40, () => 0, 1_000, 60_000)).toBe(30_000);
    const spread = new Set(Array.from({ length: 20 }, (_, i) => folderRetryDelay(2, () => i / 20, 1_000, 60_000)));
    expect(spread.size).toBe(20);
  });
});

/** Just enough IMAP for a listening connection; `drop` ends the socket right after NOTIFY's OK. */
function fakeServer(drop: boolean) {
  const accepted: number[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    accepted.push(Date.now());
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    const caps = "ENABLE NOTIFY CONDSTORE";
    socket.write(`* OK [CAPABILITY ${caps}] fake\r\n`);
    let pending = "";
    socket.on("data", (chunk) => {
      pending += chunk.toString("latin1");
      let end: number;
      while ((end = pending.indexOf("\r\n")) >= 0) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        const [tag, verb] = line.split(" ");
        if (!tag || !verb) continue;
        const command = verb.toUpperCase();
        if (command === "CAPABILITY") socket.write(`* CAPABILITY ${caps}\r\n`);
        if (command === "ENABLE") socket.write("* ENABLED CONDSTORE\r\n");
        if (command === "LOGOUT") socket.write("* BYE fake\r\n");
        socket.write(`${tag} OK ${command === "LOGIN" ? `[CAPABILITY ${caps}] ` : ""}done\r\n`);
        if (command === "NOTIFY" && drop) socket.end();
        if (command === "LOGOUT") socket.end();
      }
    });
  });
  return {
    accepted,
    start: () => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port))),
    stop: () => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }),
  };
}

const open: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const c of open.splice(0).reverse()) await c().catch(() => undefined); });

async function watchFor(drop: boolean, ms: number) {
  const server = fakeServer(drop);
  const port = await server.start();
  open.push(server.stop);
  const watch = new FolderWatch({
    config: { host: "127.0.0.1", port, secure: false, auth: { user: "fixture", pass: "fixture" } },
    ignore: () => false, ownWrite: () => false, onChange: () => {},
    retryMs: 40, maxRetryMs: 60_000, random: () => 0.5,
  });
  open.push(() => watch.close());
  watch.start();
  await new Promise((resolve) => setTimeout(resolve, ms));
  return server.accepted;
}

describe("a server that accepts NOTIFY and then drops the connection", () => {
  it("is redialled at a doubling delay, not at the first delay for ever", async () => {
    // 0, 40, 120, 280, 600, 1240 ms: six dials in 1.6 s. Forgiven on NOTIFY's OK it would be about thirty.
    const accepted = await watchFor(true, 1_600);
    expect(accepted.length, "dials in 1.6 s").toBeGreaterThanOrEqual(4);
    expect(accepted.length, "dials in 1.6 s").toBeLessThanOrEqual(7);
    const gaps = accepted.slice(1).map((t, i) => t - accepted[i]!);
    for (let i = 1; i < gaps.length; i++) expect(gaps[i]!, "each wait longer than the one before").toBeGreaterThan(gaps[i - 1]!);
  });

  it("a server that keeps the connection is dialled once", async () => {
    expect(await watchFor(false, 600)).toHaveLength(1);
  });
});
