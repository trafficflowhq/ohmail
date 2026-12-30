/**
 * THE PHONE PAGE OVER A RENEWED SIGN-IN, IN A REAL BROWSER. The built page reads through the native door, the paired
 * session and its rotating credential, against a loopback server that checks the bearer. The access token lapses while
 * the page is open, as it does on a phone opened again after some minutes: the letter opened next shows its text and
 * its files, and Settings shows the mailbox list as loaded, at a phone's width and a folded phone's, in Chromium and
 * WebKit.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MobileEngineDeps } from "../src/engine/boot";
import { pairForShell, probePairing, type PairingEnv, type ShellSession } from "../src/net/pairing";
import { ServerProfileStore, type SecureKV } from "../src/state/servers";
import type { ShellConfig } from "../src/shell/bridge-kinds";
import { HttpDoor } from "../src/shell/http-door";
import { buildShell } from "../scripts/build-shell.mjs";
import { listen, pairServer, sqlWorld } from "./helpers/pair-server";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const playwright = require_("@playwright/test") as typeof import("@playwright/test");
const { expect: see } = playwright;

const SCOPE = "p0123456789abcdef0123456789abcdef";
const out = mkdtempSync(join(tmpdir(), "renewal-page-"));
let files: Record<string, string> = {};
let door: Server;
let origin = "";

beforeAll(async () => {
  files = (await buildShell({ out, app: "ohmail" })).files;
  door = createServer((req, res) => {
    const name = new URL(req.url ?? "/", "http://door").pathname.replace(/^\/shell\//, "");
    if (!files[name]) {
      res.writeHead(403);
      res.end();
      return;
    }
    const type = name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css"
      : name.endsWith(".woff2") ? "font/woff2" : "text/html";
    res.writeHead(200, { "content-type": type });
    res.end(readFileSync(join(out, name)));
  }).listen(0, "127.0.0.1");
  await new Promise((r) => door.once("listening", r));
  origin = `http://127.0.0.1:${(door.address() as AddressInfo).port}`;
}, 120_000);
afterAll(async () => {
  await new Promise((r) => door?.close(r));
  rmSync(out, { recursive: true, force: true });
});

function memoryKV(): SecureKV {
  const map = new Map<string, string>();
  return { get: async (k) => map.get(k) ?? null, set: async (k, v) => void map.set(k, v), remove: async (k) => void map.delete(k) };
}

async function pairedSession() {
  const world = sqlWorld();
  const deps: MobileEngineDeps = {
    openExecutor: (name) => world.open(name), deleteDatabase: world.drop, uuid: () => "00000000-0000-4000-8000-000000000000",
  };
  const env: PairingEnv = { profiles: new ServerProfileStore(memoryKV()), engineDeps: deps };
  const fake = pairServer({ flavor: "managed", sessionRoute: true, accountId: "acct-1", letterReads: true });
  const at = await listen(fake.server);
  fake.addMessage("m-1", "Quarterly figures", 1);
  fake.addMessage("m-2", "Lunch on Friday");
  fake.mintPairToken("tok-1");
  const probed = await probePairing(env, { origin: at, pin: null });
  if (probed.kind === "refused") throw new Error("probe refused");
  const outcome = await pairForShell(env, { admission: probed.admission, token: "tok-1" });
  if (outcome.kind !== "shell") throw new Error("not a shell session");
  expect((await outcome.session.verifyIdentity()).kind).toBe("verified");
  // As the app's connection layer does: a renewal is checked against the pairing's account at once.
  outcome.session.bearer!.onRenewed(() => void outcome.session.verifyIdentity());
  return { fake, session: outcome.session };
}

async function phonePage(
  browserName: "chromium" | "webkit", width: number, session: ShellSession, place: string, failFirstList = false,
) {
  const config: ShellConfig = {
    app: "ohmail", other: "here", language: "en", scope: SCOPE, accountId: "acct-1", setting: "managed",
    serverName: "mail.example", build: { version: "2.0.0", commit: "abc" }, place, oldCopy: "absent",
    notifications: "default", notices: ["ohbox", "screener", "pairing"],
    facts: { posture: { folds: [], hasFold: false }, insets: { top: 0, right: 0, bottom: 0, left: 0 }, keyboard: { height: 0 }, online: true },
  };
  const http = new HttpDoor({ live: () => ({ session, scope: SCOPE }), ready: () => true });
  const browser = await playwright[browserName].launch();
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: true });
  const page = await context.newPage();
  let failing = failFirstList;
  await page.exposeFunction("__askNativeHttp", (ask: Parameters<HttpDoor["request"]>[0]) => {
    if (failing && ask.path.startsWith("/mailboxes")) {
      failing = false;
      return { status: 503, headers: [["content-type", "application/json"]], body: { as: "text", text: '{"error":{"code":"unavailable"}}' } };
    }
    return http.request(ask, new AbortController().signal);
  });
  await page.addInitScript((given) => {
    const w = window as unknown as Record<string, unknown>;
    const listeners: ((e: { data: string }) => void)[] = [];
    const reply = (m: object) => setTimeout(() => { for (const l of listeners) l({ data: JSON.stringify(m) }); }, 0);
    const answers: Record<string, object> = {
      config: given, kept: { words: [], refused: [] }, keptRows: { rows: [], more: false }, keepRows: { kept: true }, keep: { kept: true },
      "phone.name": { rows: [] }, "phone.organize": { rows: [] },
    };
    w.ohmailShell = {
      postMessage(text: string) {
        const m = JSON.parse(text) as { id: number; epoch: string; kind: string };
        const envelope = { id: m.id, epoch: m.epoch, ok: true };
        if (m.kind === "http") {
          void (w.__askNativeHttp as (r: object) => Promise<object>)(m)
            .then((a) => reply({ ...envelope, ...a, ok: !("refused" in a) }));
          return;
        }
        reply({ ...envelope, ...(answers[m.kind] ?? {}) });
      },
      addEventListener(_t: string, l: (e: { data: string }) => void) { listeners.push(l); },
      wake: () => { for (const l of listeners) l({ data: JSON.stringify({ type: "wake", epoch: "e1", why: "foreground" }) }); },
      removeEventListener() {},
    };
  }, config);
  await page.goto(`${origin}/shell/index.html?epoch=e1`);
  return { page, close: () => browser.close() };
}

const CASES = [
  ["chromium", 390], ["chromium", 900], ["webkit", 390], ["webkit", 900],
] as const;

describe.each(CASES)("a renewed sign-in in %s at %i px", (browserName, width) => {
  it("opens the next letter with its text and its files", async () => {
    const { fake, session } = await pairedSession();
    const { page, close } = await phonePage(browserName, width, session, "#/ohbox");
    try {
      const row = page.locator(".oh-row[data-listing]").filter({ hasText: "Quarterly figures" });
      await see(row).toBeVisible({ timeout: 15_000 });
      fake.expireAccess();
      const pressed = Date.now();
      await row.locator(".oh-row-open").click();
      await see(page.getByText("The text of m-1", { exact: true })).toBeVisible({ timeout: 15_000 });
      await see(page.getByText("file-0", { exact: false }).first()).toBeVisible({ timeout: 15_000 });
      expect(Date.now() - pressed, "the letter's text and files came in seconds").toBeLessThan(3_000);
      await see(page.getByText("The full message didn't load, so this is its preview.")).toHaveCount(0);
      await see(page.getByText("Couldn't load this message's files.")).toHaveCount(0);
    } finally {
      await close();
      fake.server.close();
    }
  }, 120_000);

  it("shows the mailbox list as loaded in Settings", async () => {
    const { fake, session } = await pairedSession();
    fake.expireAccess();
    const { page, close } = await phonePage(browserName, width, session, "#/settings/mailboxes");
    const opened = Date.now();
    try {
      await see(page.getByText("box@fake.test").first()).toBeVisible({ timeout: 15_000 });
      expect(Date.now() - opened, "the mailbox list came in seconds").toBeLessThan(3_000);
      await page.waitForTimeout(1_000);
      await see(page.getByText("This part of ohmail couldn't load", { exact: false })).toHaveCount(0);
      await see(page.getByText("Reconnecting", { exact: true })).toHaveCount(0);
    } finally {
      await close();
      fake.server.close();
    }
  }, 120_000);

  it("says the Mailboxes line from the list on screen after one read of it failed", async () => {
    const { fake, session } = await pairedSession();
    const { page, close } = await phonePage(browserName, width, session, "#/settings/mailboxes", true);
    try {
      await see(page.getByText("box@fake.test").first()).toBeVisible({ timeout: 15_000 });
      if (width >= 900) {
        await see(page.getByRole("button", { name: /Mailboxes/ }).first()).toContainText("Connected", { timeout: 5_000 });
      }
      await see(page.getByText("This part of ohmail couldn't load", { exact: false })).toHaveCount(0, { timeout: 5_000 });
    } finally {
      await close();
      fake.server.close();
    }
  }, 120_000);

  it("shows a letter that arrived while the phone was away within seconds of coming back", async () => {
    const { fake, session } = await pairedSession();
    const { page, close } = await phonePage(browserName, width, session, "#/ohbox");
    try {
      await see(page.locator(".oh-row[data-listing]").filter({ hasText: "Lunch on Friday" })).toBeVisible({ timeout: 15_000 });
      const shown = (state: "hidden" | "visible") => page.evaluate((to) => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => to });
        Object.defineProperty(document, "hidden", { configurable: true, get: () => to === "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      }, state);
      await shown("hidden");
      await page.waitForTimeout(4_000);
      fake.expireAccess();
      fake.addMessage("m-3", "Train times");
      const back = Date.now();
      await shown("visible");
      await page.evaluate(() => (window as unknown as { ohmailShell: { wake(): void } }).ohmailShell.wake());
      await see(page.locator(".oh-row[data-listing]").filter({ hasText: "Train times" })).toBeVisible({ timeout: 15_000 });
      expect(Date.now() - back, "the list caught up").toBeLessThan(3_000);
    } finally {
      await close();
      fake.server.close();
    }
  }, 120_000);
});
