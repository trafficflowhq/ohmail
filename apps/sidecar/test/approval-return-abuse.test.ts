import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { openApprovalReturn, type ApprovalReturn } from "../src/approval-return.js";

/** Every program and web page on this computer can reach the listener's port. Only the exact return may be heard. */
const CODE = "4" + "07183";
let open: ApprovalReturn | null = null;
afterEach(() => { open?.close(); open = null; });

async function armed() {
  open = (await openApprovalReturn())!;
  const id = randomUUID();
  open.arm(id, 30);
  const [port, path] = open.destination.split("/") as [string, string];
  return { back: open, id, port: Number(port), target: `/${path}/${id}?code=${CODE}`, path };
}

/** One request as written, and all that came back. */
const raw = (port: number, text: string, host = "127.0.0.1") => new Promise<string>((resolve, reject) => {
  let answer = "";
  const socket = connect(port, host, () => socket.end(text));
  socket.setTimeout(3_000, () => { socket.destroy(); resolve(answer); });
  socket.on("data", (part) => { answer += String(part); }).on("close", () => resolve(answer)).on("error", reject);
});
const get = (port: number, target: string, host = `127.0.0.1:${port}`, method = "GET") =>
  raw(port, `${method} ${target} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);

describe("the return's listener", () => {
  it("hears the exact return once, answers with the fixed page alone, and is gone", async () => {
    const { back, id, port, target } = await armed();
    const answer = await get(port, target);
    expect(answer).toMatch(/^HTTP\/1\.1 303 /);
    expect(answer).toContain(`location: https://ohmail.app/approve?request=${id}#returned\r\n`);
    expect(answer.toLowerCase()).toContain("cache-control: no-store");
    expect(answer.toLowerCase()).toContain("referrer-policy: no-referrer");
    expect(answer).not.toContain(CODE);
    expect(back.code).toBe(CODE);
    await expect(get(port, target.replace(CODE, "111" + "111"))).rejects.toThrow();
    expect(back.code).toBe(CODE);
  });

  it.each([
    ["another name for this computer", (p: number) => `localhost:${p}`],
    ["a name that was pointed at this computer", (p: number) => `mail.example:${p}`],
    ["no port", () => "127.0.0.1"],
    ["a name in front", (p: number) => `x@127.0.0.1:${p}`],
  ])("does not hear a page that reached it under %s", async (_what, host) => {
    const { back, port, target } = await armed();
    expect(await get(port, target, host(port))).toMatch(/^HTTP\/1\.1 404 /);
    expect(back.code).toBeUndefined();
  });

  it("tells a page of another site nothing, and gives it no leave to read", async () => {
    const { back, port, path } = await armed();
    for (const target of ["/", `/${path}`, `/${path}/`, `/${path}/${randomUUID()}?code=${CODE}`, "/favicon.ico"]) {
      const answer = await get(port, target);
      expect(answer).toMatch(/^HTTP\/1\.1 404 /);
      expect(answer.toLowerCase()).not.toContain("access-control");
      expect(answer).not.toContain("ohmail");
    }
    expect(back.code).toBeUndefined();
  });

  it.each(["HEAD", "POST", "OPTIONS", "PUT"])("does not hear %s", async (method) => {
    const { back, port, target } = await armed();
    expect(await get(port, target, undefined, method)).toMatch(/^HTTP\/1\.1 404 /);
    expect(back.code).toBeUndefined();
  });

  it.each([
    ["more after the code", (t: string) => `${t}&next=https://mail.example`],
    ["seven digits", (t: string) => `${t}1`],
    ["five digits", (t: string) => t.slice(0, -1)],
    ["letters", (t: string) => t.replace(CODE, "abcdef")],
    ["an encoded digit", (t: string) => t.replace(CODE, "%34" + CODE.slice(1))],
    ["a step up the path", (t: string) => `/x/..${t}`],
    ["a whole address", (t: string) => `http://127.0.0.1${t}`],
  ])("does not hear a return with %s", async (_what, change) => {
    const { back, port, target } = await armed();
    expect(await get(port, change(target))).toMatch(/^HTTP\/1\.1 404 /);
    expect(back.code).toBeUndefined();
  });

  it("refuses an overlong request and stays there for the real one", async () => {
    const { back, port, target } = await armed();
    expect(await get(port, "/" + "a".repeat(20_000))).not.toMatch(/ 303 /);
    expect(back.code).toBeUndefined();
    expect(await get(port, target)).toMatch(/ 303 /);
  });

  it("hears nothing before its request is known and nothing after its time", async () => {
    open = (await openApprovalReturn())!;
    const [port, path] = open.destination.split("/") as [string, string];
    expect(await get(Number(port), `/${path}/undefined?code=${CODE}`)).toMatch(/ 404 /);
    open.arm(randomUUID(), 0.05);
    await expect.poll(() => get(Number(port), "/").then(() => "open", () => "closed")).toBe("closed");
    expect(open.code).toBeUndefined();
  });

  it("is not there for other computers", async () => {
    const { port, target } = await armed();
    const others = Object.values(networkInterfaces()).flat().filter((a) => a && !a.internal && a.family === "IPv4");
    for (const { address } of others.slice(0, 3) as { address: string }[]) {
      await expect(raw(port, `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`, address)).rejects.toThrow();
    }
  });
});
