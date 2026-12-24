import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * THE TEST MAIL SERVER, ANSWERING AT ONCE. Through `prompt-mail-relay.py` (which says why) a SELECT
 * takes a third of a millisecond instead of 42, and a test of the mail engine sends hundreds. The relay
 * dials the container itself: docker's own port forwarder in between puts the same 40 ms back.
 *
 * Linux with docker and python3; anywhere else, and with a server docker does not run, the suite dials
 * the server as before. `OHMAIL_PROMPT_MAIL=0` is a person asking for that.
 */
const RELAY = fileURLToPath(new URL("./prompt-mail-relay.py", import.meta.url));
const relays: ChildProcess[] = [];

/** The container's own address behind a port it publishes on this machine, or null. */
function containerBehind(port: number): { host: string; port: number } | null {
  const docker = (...args: string[]): string =>
    execFileSync("docker", args, { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  const [id, ...more] = docker("ps", "-q", "--filter", `publish=${port}`).split("\n").filter(Boolean);
  if (id === undefined || more.length > 0) return null;
  const { Networks, Ports } = JSON.parse(docker("inspect", "--format", "{{json .NetworkSettings}}", id)) as {
    Networks: Record<string, { IPAddress: string }>; Ports: Record<string, { HostPort: string }[] | null>;
  };
  const host = Object.values(Networks).map((n) => n.IPAddress).find(Boolean);
  const inside = Object.entries(Ports).find(([, at]) => at?.some((a) => Number(a.HostPort) === port))?.[0];
  return host === undefined || inside === undefined ? null : { host, port: parseInt(inside, 10) };
}

/** The relay's port in front of the published `port`, or `port` itself where there can be none. */
async function promptly(port: number): Promise<number> {
  const to = containerBehind(port);
  if (to === null) return port;
  const relay = spawn("python3", [RELAY, to.host, String(to.port)], { stdio: ["pipe", "pipe", "ignore"] });
  relays.push(relay);
  return new Promise((resolve) => {
    relay.once("error", () => { resolve(port); });
    relay.once("exit", () => { resolve(port); });
    relay.stdout.once("data", (line: Buffer) => { resolve(Number(line.toString()) || port); });
    relay.unref();
  });
}

/** Stand the relays up and name them in `env` for every test file. */
export async function answerPromptly(env: NodeJS.ProcessEnv, at: { host: string; port: number }[]): Promise<void> {
  if (process.platform !== "linux" || env.OHMAIL_PROMPT_MAIL === "0") return;
  if (at.some((a) => a.host !== "127.0.0.1" && a.host !== "localhost")) return;
  try {
    const [imap, smtp] = await Promise.all(at.map((a) => promptly(a.port)));
    env.IMAP_PORT = String(imap);
    env.SMTP_PORT = String(smtp);
  } catch { /* no docker here: the published ports stand */ }
}

export function endRelays(): void {
  for (const r of relays.splice(0)) r.kill();
}
