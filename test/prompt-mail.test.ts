import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";

/**
 * The relay in front of the test mail server (`test/support/prompt-mail-relay.py`): an answer written in
 * small pieces arrives without the 40 ms the kernel puts between them, bytes are the server's own, and an
 * end and a reset reach the other side as what they are (tests cut connections through it).
 */
const LINUX = process.platform === "linux";
const open: { server?: net.Server; relay?: ChildProcess }[] = [];
afterEach(() => { for (const o of open.splice(0)) { o.server?.close(); o.relay?.kill(); } });

/** A server that greets each line with two small writes, and does what a line asks: `end` or `reset`. */
async function rig(): Promise<{ direct: number; relayed: number }> {
  const server = net.createServer({ noDelay: false }, (s) => {
    s.on("error", () => undefined).on("data", (d) => {
      const line = d.toString();
      if (line.startsWith("reset")) { s.resetAndDestroy(); return; }
      if (line.startsWith("end")) { s.end("bye\r\n"); return; }
      s.write("* one\r\n");
      setImmediate(() => { s.write("* two\r\n"); setImmediate(() => { s.write(`done ${line}`); }); });
    });
  });
  await new Promise<void>((r) => { server.listen(0, "127.0.0.1", r); });
  const direct = (server.address() as net.AddressInfo).port;
  const relay = spawn("python3", [`${import.meta.dirname}/support/prompt-mail-relay.py`, "127.0.0.1", String(direct)]);
  open.push({ server, relay });
  const relayed = Number(await new Promise<string>((r) => { relay.stdout.once("data", (d: Buffer) => { r(d.toString()); }); }));
  return { direct, relayed };
}

async function dial(port: number) {
  const s = net.connect({ host: "127.0.0.1", port, noDelay: true });
  await new Promise((r) => { s.once("connect", r); });
  const ask = async (line: string): Promise<{ said: string; ms: number }> => {
    const from = performance.now();
    s.write(`${line}\r\n`);
    let said = "";
    while (!said.includes(`done ${line}`)) said += String(await new Promise((r) => { s.once("data", r); }));
    return { said, ms: performance.now() - from };
  };
  return { s, ask };
}
const middle = (ms: number[]): number => ms.sort((a, b) => a - b)[Math.floor(ms.length / 2)]!;

describe.runIf(LINUX)("the relay in front of the test mail server", () => {
  it("brings an answer in pieces whole, without the wait between them", async () => {
    const { direct, relayed } = await rig();
    const [slow, prompt] = [await dial(direct), await dial(relayed)];
    const took = { slow: [] as number[], prompt: [] as number[] };
    // The kernel acknowledges a new connection's first packets at once by itself: the later answers count.
    for (let i = 0; i < 30; i++) {
      took.slow.push((await slow.ask(`a${i}`)).ms);
      const answer = await prompt.ask(`a${i}`);
      expect(answer.said).toBe(`* one\r\n* two\r\ndone a${i}\r\n`);
      took.prompt.push(answer.ms);
    }
    expect(middle(took.slow.slice(-9)), "control: this kernel puts no wait between the pieces").toBeGreaterThan(30);
    expect(middle(took.prompt.slice(-9))).toBeLessThan(20);
    slow.s.destroy(); prompt.s.destroy();
  });

  it("a folder made again after it was deleted is made in a later second, as its UIDVALIDITY needs", async () => {
    const { relayed } = await rig();
    const [one, other] = [await dial(relayed), await dial(relayed)];
    await new Promise((r) => { setTimeout(r, 1_050 - (Date.now() % 1_000)); }); // early in a second, so it cannot pass by itself
    const deleted = Math.floor(Date.now() / 1_000);
    await one.ask('a1 DELETE "Papers"');
    expect(Math.floor(Date.now() / 1_000), "premise: the second has not passed").toBe(deleted);
    await other.ask('b1 CREATE "Papers"');
    expect(Math.floor(Date.now() / 1_000)).toBeGreaterThan(deleted);
    const next = performance.now();
    await other.ask('b2 CREATE "More"');
    expect(performance.now() - next, "a CREATE with no folder just freed waits for nothing").toBeLessThan(500);
    one.s.destroy(); other.s.destroy();
  });

  it("an end is an end and a reset is a reset, from either side", async () => {
    const { relayed } = await rig();
    const over = async (line: string): Promise<string> => {
      const { s } = await dial(relayed);
      let said = "";
      s.on("data", (d) => { said += d.toString(); });
      const how = new Promise<string>((r) => {
        s.once("error", (e: NodeJS.ErrnoException) => { r(e.code ?? "error"); });
        s.once("end", () => { r(`end after ${JSON.stringify(said)}`); });
      });
      s.write(`${line}\r\n`);
      return how;
    };
    expect(await over("end")).toBe('end after "bye\\r\\n"');
    expect(await over("reset")).toBe("ECONNRESET");
    // And another connection is served after both.
    const { s, ask } = await dial(relayed);
    expect((await ask("still there")).said).toContain("done still there");
    s.destroy();
  });
});
