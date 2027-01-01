/**
 * THE READER STAYS WHERE IT IS READ AFTER A SEND, in a real browser: the send frames' harness (the real shell over a
 * memory mirror with the app's stylesheets) in Chromium and WebKit at a desk's width, a conversation of twenty
 * letters, a mirror that carries no mailbox rows (as a Cloud tab's does: the roster names the address).
 *
 * A reply or a forward is sent from the conversation's own dock. The message on its way stands in the conversation,
 * then gives way to the account's own copy, and ten seconds after the press the Sent copy the server filed takes that
 * copy's place. Through both changes the letter on the reading line keeps its place on screen: the reader never moves
 * by itself, whether the person read on in the middle of the conversation or stayed where the send left them, in
 * either conversation order. The sent letter shows the account's own face and "You", as the account's other letters
 * do, from the moment the copy joins.
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import readerEn from "../../../packages/app/messages/reader.en.json" with { type: "json" };
import writeEn from "../../../packages/app/messages/write.en.json" with { type: "json" };

const ROOT = process.cwd();
const require_ = createRequire(resolve(ROOT, "package.json"));
const pw = require_("@playwright/test") as typeof import("@playwright/test");
type Browser = Awaited<ReturnType<typeof pw.chromium.launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".png": "image/png",
};
const SUBJECT = /Glaze delivery for the December evening/;
const RECIPIENT = "giulia@terraglaze.example";
const ME = "mila@lichtgrat.example";
/** The Sent copy the server filed reaches the mirror this long after the press. */
const FILED_AFTER_MS = 10_000;

let server: Server | null = null;
let base = "";
let out = "";

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), "ohmail-reader-after-send-"));
  execFileSync(process.execPath, [join(ROOT, "apps/webapp/test/send-frames/build-harness.mjs"), "--out", out], {
    cwd: ROOT,
    stdio: "ignore",
  });
  server = createServer((req, res) => {
    const path = resolve(out, `.${new URL(req.url ?? "/", "http://x").pathname.replace(/\/$/, "/index.html")}`);
    if (!path.startsWith(out) || !existsSync(path)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
    res.end(readFileSync(path));
  });
  await new Promise<void>((ready) => server!.listen(0, "127.0.0.1", ready));
  const at = server.address();
  base = `http://127.0.0.1:${typeof at === "object" && at ? at.port : 0}/`;
}, 240_000);

afterAll(async () => {
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  if (out) rmSync(out, { recursive: true, force: true });
});

type Order = "bottom" | "top";

/** The twenty-letter conversation open at 1440 wide; its Sent copy's text comes over a network, as a server's does. */
async function conversation(
  browser: Browser,
  order: Order,
  viewport = { width: 1440, height: 900 },
): Promise<Page> {
  const context = await browser.newContext({
    viewport,
    locale: "en-GB",
    timezoneId: "Europe/Zurich",
  });
  const page = await context.newPage();
  await page.goto(`${base}?lang=en&long=17&nomailbox&filedBody=400${order === "top" ? "&order=top" : ""}#/ohbox`);
  await page.waitForFunction(() => (window as unknown as { __sf?: { ready?: boolean } }).__sf?.ready === true);
  await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
  await page.locator("[data-read-column] [data-conv-id]").nth(19).waitFor();
  await settled(page);
  return page;
}

/** Wait until the conversation's scroller and its letters stand still for a dozen frames. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        const port = document.querySelector<HTMLElement>("[data-read-column] [data-reading-scroll]")!;
        let last = "";
        let still = 0;
        const look = () => {
          const at = `${port.scrollTop}/${port.scrollHeight}`;
          still = at === last ? still + 1 : 0;
          last = at;
          if (still >= 12) done();
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
  );
}

/** Where the column stands: its scroll, and the letter on its reading line (just under the sticky head) with its top. */
function position(page: Page, id?: string) {
  return page.evaluate((anchored) => {
    const port = document.querySelector<HTMLElement>("[data-read-column] [data-reading-scroll]")!;
    const top = port.getBoundingClientRect().top;
    const head = port.querySelector(".oh-readinghead")?.getBoundingClientRect().bottom ?? top;
    const letters = [...port.querySelectorAll<HTMLElement>("[data-conv-id]")];
    const letter =
      anchored === undefined
        ? letters.find((l) => l.getBoundingClientRect().bottom > head + 20)
        : letters.find((l) => l.dataset.convId === anchored);
    return {
      scrollTop: Math.round(port.scrollTop),
      id: letter?.dataset.convId ?? null,
      offset: letter ? Math.round(letter.getBoundingClientRect().top - top) : null,
    };
  }, id);
}

/**
 * The column stands where it was read: the letter on the reading line at the same place on screen (to the pixel WebKit
 * rounds a scroll to), and where nothing changed above it the same scroll. A column at its very top (the newest-first
 * column, where the send left it) keeps its top, as a browser's own scroll anchoring does: the sent letter stands there.
 */
async function standsAsRead(
  page: Page,
  order: Order,
  read: Awaited<ReturnType<typeof position>>,
  when: string,
): Promise<void> {
  const now = await position(page, read.id!);
  if (read.scrollTop === 0) {
    expect(now.scrollTop, `${when}: the column keeps its top`).toBe(0);
    return;
  }
  expect(now.id, `${when}: the letter read is still there`).toBe(read.id);
  expect(Math.abs(now.offset! - read.offset!), `${when}: the letter read stays put (${read.offset} → ${now.offset})`)
    .toBeLessThanOrEqual(1);
  if (order === "bottom")
    expect(Math.abs(now.scrollTop - read.scrollTop), `${when}: the column did not scroll`).toBeLessThanOrEqual(1);
}

/** Open the dock with `verb`, write, and press Send. A forward is addressed first. */
async function send(page: Page, verb: "reply" | "forward", lines = 1): Promise<void> {
  /* Read away from the latest letter, the panel's Reply answers it and says so. */
  const name =
    verb === "reply"
      ? new RegExp(`^(${readerEn.reader.verb.reply}|${readerEn.reader.verb.replyToLatest})$`)
      : new RegExp(`^${readerEn.reader.key.forward}$`);
  await page.locator(".oh-sheet-foot").getByRole("button", { name }).click();
  const editor = page.locator('.oh-sheet-dock .oh-composer [contenteditable="true"][role="textbox"]');
  await editor.waitFor();
  if (verb === "forward") {
    await page.keyboard.type(RECIPIENT);
    await page.keyboard.press("Enter");
  }
  await editor.click();
  for (let line = 0; line < lines; line++) {
    if (line > 0) await page.keyboard.press("Enter");
    await page.keyboard.insertText("Thursday before noon works for the atelier.");
  }
  await page.keyboard.press("Control+Enter");
}

/** Whether Undo can be pressed where it stands: nothing over it, no edge through it. */
function undoInView(page: Page): Promise<boolean> {
  return page
    .locator("[data-outgoing]")
    .getByRole("button", { name: writeEn.write.undo.word })
    .evaluate((undo) => {
      const box = undo.getBoundingClientRect();
      return [box.top + 1, box.bottom - 1].every((y) =>
        undo.contains(document.elementFromPoint(box.left + box.width / 2, y)),
      );
    });
}

/** The person's own wheel, over the letters, half the way back from where the send left the column. */
async function readOn(page: Page, order: Order): Promise<void> {
  const port = page.locator("[data-read-column] [data-reading-scroll]");
  const box = (await port.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const room = await port.evaluate((el) => el.scrollHeight - el.clientHeight);
  for (let step = 0; step < 6; step++) await page.mouse.wheel(0, ((order === "bottom" ? -1 : 1) * room) / 12);
  await page.waitForTimeout(400);
  await settled(page);
}

/** The ids of the conversation's letters as drawn. */
function letterIds(page: Page): Promise<string[]> {
  return page
    .locator("[data-read-column] [data-reading-scroll] [data-conv-id]")
    .evaluateAll((letters) => letters.map((l) => (l as HTMLElement).dataset.convId!));
}

/** The head of the letter the send added (the one not among `before`): its face's letter and the sender line. */
function sentHead(page: Page, before: readonly string[]) {
  return page.evaluate((known) => {
    const port = document.querySelector<HTMLElement>("[data-read-column] [data-reading-scroll]")!;
    const own = [...port.querySelectorAll<HTMLElement>("[data-conv-id]")].filter(
      (l) => !known.includes(l.dataset.convId!),
    );
    const letter = own[0];
    return {
      count: own.length,
      face: letter?.querySelector(".oh-avatar")?.textContent?.trim() ?? null,
      sender: letter?.querySelector(".oh-messagehead-sender")?.textContent?.trim() ?? null,
    };
  }, before);
}

const CASES = [
  { order: "bottom", verb: "reply", where: "middle" },
  { order: "bottom", verb: "forward", where: "end" },
  { order: "top", verb: "forward", where: "middle" },
  { order: "top", verb: "reply", where: "end" },
] as const;

const ENGINES = [
  ["chromium", pw.chromium],
  ["webkit", pw.webkit],
] as const;
for (const [name, engine] of ENGINES) {
  describe.runIf(existsSync(engine.executablePath()))(`${name}: the reader after a send from its dock`, () => {
    let browser: Browser | null = null;
    beforeAll(async () => {
      browser = await engine.launch();
    }, 120_000);
    afterAll(async () => {
      await browser?.close();
    });

    it.each(CASES)(
      "a $verb, newest at the $order, read on at the $where: no letter moves when the copy joins or the Sent copy lands",
      async ({ order, verb, where }) => {
        const page = await conversation(browser!, order);
        try {
          const before = await letterIds(page);
          if (where === "middle") await readOn(page, order);
          const pressed = Date.now();
          await send(page, verb);
          await page.locator("[data-outgoing]").waitFor();
          await settled(page);
          if (where === "middle") await readOn(page, order);
          const read = await position(page);
          expect(read.id, "a letter stands on the reading line").not.toBeNull();

          /* The message on its way gives way to the account's own copy. */
          await page.waitForFunction(() => window.__sf.delivered.length === 1, undefined, { timeout: 30_000 });
          await page.locator("[data-outgoing]").waitFor({ state: "detached", timeout: 30_000 });
          await settled(page);
          await standsAsRead(page, order, read, "the copy joined");
          const joined = await sentHead(page, before);
          expect(joined.count, "the copy joined the conversation").toBe(1);
          expect(joined.face, "the copy wears the account's face").toBe("M");
          expect(joined.sender, "the copy is said as the account's own").toContain(readerEn.reader.head.youSender);

          /* Ten seconds after the press the Sent copy the server filed takes the copy's place. */
          await page.waitForTimeout(Math.max(0, FILED_AFTER_MS - (Date.now() - pressed)));
          await page.evaluate(() => window.__sf.fileSent());
          await page.locator(`[data-conv-id^="filed-"][data-body-ready]`).waitFor({ timeout: 10_000 });
          await settled(page);
          await standsAsRead(page, order, read, "the Sent copy landed");
          const filed = await sentHead(page, before);
          expect(filed.count, "the Sent copy stands in the copy's place").toBe(1);
          expect(filed.face).toBe("M");
          expect(filed.sender).toContain(readerEn.reader.head.youSender);
          expect(filed.sender).toContain(ME);
        } finally {
          await page.context().close();
        }
      },
      60_000,
    );

    it.each([
      { width: 1440, height: 900, lines: 36 },
      { width: 720, height: 480, lines: 10 },
    ])("a reply taller than the $height px window stands with Undo in view", async ({ width, height, lines }) => {
      const page = await conversation(browser!, "bottom", { width, height });
      try {
        await send(page, "reply", lines);
        await page.locator("[data-outgoing]").waitFor();
        await settled(page);
        expect(await undoInView(page)).toBe(true);
        /* The person's own scroll is never taken back. */
        await page.mouse.move(width * 0.75, height / 2);
        await page.mouse.wheel(0, 200);
        await page.waitForTimeout(300);
        const read = await position(page);
        await page.waitForTimeout(600);
        expect((await position(page)).scrollTop).toBe(read.scrollTop);
      } finally {
        await page.context().close();
      }
    }, 90_000);
  });
}
