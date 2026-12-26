import type { Locator, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import frameDe from "../../messages/frame.de.json" with { type: "json" };
import de from "../../messages/write.de.json" with { type: "json" };
import en from "../../messages/write.en.json" with { type: "json" };
import type { ComposeFields, MailSend } from "@ohmail/app-logic/writing/compose";
import { chromium } from "../support/browser-page.js";
import { openPlacesPage } from "./places-pages.js";
import { replyControlsPage } from "./reply-controls-page.js";
import { writeStatesPage } from "./write-states.mjs";

const ORIGIN = "http://write.states.invalid";
const WIDTH = 320;
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
let html = "";

beforeAll(async () => {
  html = await writeStatesPage();
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

const at = (name: string | null, address: string) => ({ name, address, elsewhere: true });
const ASKED = {
  short: at("Vera Frei", "vera@home.example"),
  "a long name": at(
    `Anna Berger, ${"Leiterin Kundendienst ".repeat(6)}(anna@bank.example)`,
    "anna@evil.example",
  ),
  "a long address": at(
    "Anna Berger",
    "anna.berger.kundendienst.vorgang@kundendienst.bank-example.langer-name.evil.example",
  ),
  "a Hebrew name": at("ענת ברגר", "anat@home.example"),
  "no name": at(null, "desk@shop.example"),
};

it.each([390, 1024, 1440])(
  "at %i draws the address an answer goes to instead of the sender's whole, told and opened",
  async (width) => {
    const phone = width === 390;
    const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch: phone });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      for (const [what, who] of Object.entries(ASKED)) {
        const line = who.name === null ? who.address : `"${who.name}" <${who.address}>`;
        const told = { to: [who], cc: [{ name: "Cara Wyss", address: "cara@post.example" }] };
        for (const opened of [undefined, { to: `${line}, `, cc: "", bcc: "" }]) {
          const asked = encodeURIComponent(JSON.stringify({ told, opened }));
          await page.goto(
            `${ORIGIN}/?state=draft&device=${phone ? "phone" : "desktop"}&inline=reply&people=${asked}`,
          );
          await page.locator('html[data-ready="1"]').waitFor();
          const name = `${what.replaceAll(" ", "-")}-${opened ? "opened" : "told"}-${width}`;
          if (process.env.WRITE_SHOTS)
            await page
              .locator(".oh-recipients")
              .first()
              .screenshot({ path: `${process.env.WRITE_SHOTS}/${name}.png` });
          const drawn = await page.evaluate((address) => {
            const parts = [...document.querySelectorAll(".oh-recipients bdi, .oh-recipients-who > *")];
            const part = parts.find((element) => element.textContent === address);
            if (!part) return "nowhere";
            const range = document.createRange();
            range.selectNodeContents(part);
            const lines = [...range.getClientRects()];
            if (lines.length === 0) return "not drawn";
            for (let box: Element | null = part; box; box = box.parentElement) {
              if (getComputedStyle(box).overflowX === "visible") continue;
              const edge = box.getBoundingClientRect();
              if (
                lines.some(
                  (l) => l.left < edge.left - 1 || l.right > edge.right + 1 || l.bottom > edge.bottom + 1,
                )
              )
                return `cut by ${box.className}`;
            }
            return "whole";
          }, who.address);
          expect.soft(drawn, name).toBe("whole");
        }
      }
    } finally {
      await page.close();
    }
  },
  60_000,
);

it.each(["reply", "forward"])(
  "keeps the sender readable beside a substitution notice in %s",
  async (mode) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(
        `${ORIGIN}/?state=draft&device=desktop&inline=${mode}&fromnote=substituted&mailbox-name=Work`,
      );
      await page.locator('html[data-ready="1"]').waitFor();
      const row = page.locator('.oh-recipients-line[data-line="from"]');
      for (const extra of [0, 120]) {
        const layout = await row.evaluate((line, length) => {
          const sender = line.querySelector(".oh-slot")!;
          const tag = line.querySelector(".oh-tag")!;
          const notice = line.querySelector(".oh-recipients-state")!;
          if (length) sender.prepend("a".repeat(length));
          const identity = sender.getBoundingClientRect();
          const label = tag.getBoundingClientRect();
          return {
            width: identity.width,
            wraps: label.height > identity.height,
            below: notice.getBoundingClientRect().top >= identity.bottom,
            fits: line.scrollWidth <= line.clientWidth,
          };
        }, extra);
        expect(layout.width).toBeGreaterThan(150);
        expect(layout).toMatchObject({ wraps: false, below: true, fits: true });
      }
    } finally {
      await page.close();
    }
  },
);

it.each([
  ["en", en],
  ["de", de],
] as const)(
  "keeps Discard reachable below its explanation in narrow Write (%s)",
  async (lang, words) => {
    const page = await browser!.newPage({ viewport: { width: WIDTH, height: 800 }, hasTouch: true });
    try {
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
      );
      await page.goto(`${ORIGIN}/?state=draft&device=phone&discard=sent-elsewhere&lang=${lang}`);
      await page.locator('html[data-ready="1"]').waitFor();

      const letter = page.getByRole("region", { name: words.write.letter, exact: true });
      const sentence = words.compose.cancelWhatSentElsewhereTyped;
      const explanation = letter.getByText(sentence, { exact: true });
      const toolbar = letter.getByRole("toolbar", { name: words.write.verbs, exact: true });
      const discard = toolbar.getByRole("button", {
        name: `${words.write.discard}. ${sentence}`,
        exact: true,
      });

      expect(await explanation.isVisible(), "the discard explanation").toBe(true);
      expect(await discard.isVisible(), "the named Discard button").toBe(true);
      const note = (await explanation.boundingBox())!;
      const actions = (await toolbar.boundingBox())!;
      expect(note.x).toBeGreaterThanOrEqual(0);
      expect(note.x + note.width).toBeLessThanOrEqual(WIDTH);
      expect(note.y + note.height).toBeLessThanOrEqual(actions.y);
      await discard.click({ trial: true });
    } finally {
      await page.close();
    }
  },
  30_000,
);

it.each([
  ["desktop", 1440],
  ["phone", 390],
] as const)(
  "opens the committed recipient's menu in %s Write",
  async (device, width) => {
    const phone = device === "phone";
    const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch: phone });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?device=${device}`);
      await page.locator('html[data-ready="1"]').waitFor();
      const address = "workshop-coordinator@neighbourhood-classes.example";
      const to = page.getByRole("group", { name: "To", exact: true });
      const input = to.getByRole("combobox");
      const subject = page.getByRole("textbox", { name: "Subject" });
      await subject.fill("Next workshop");
      await input.fill(address);
      await input.press("Enter");

      const chip = to.getByRole("button", { name: address, exact: true });
      if (phone) await chip.tap();
      else await chip.click();
      const menu = page.getByRole("menu", { name: address, exact: true });
      expect(await menu.count(), "pressing the recipient opens its menu").toBe(1);
      const heading = menu.getByRole("heading", { name: address, exact: true });
      expect(await heading.isVisible()).toBe(true);
      expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await chip.getAttribute("aria-expanded")).toBe("true");
      expect(await menu.getByRole("menuitemradio", { name: "To", checked: true }).count()).toBe(1);
      await page.keyboard.press("Escape");
      expect(await menu.count()).toBe(0);
      expect(await chip.getAttribute("aria-expanded")).toBe("false");
      expect(await chip.evaluate((el) => el === document.activeElement)).toBe(true);
      await chip.press("Enter");
      await menu.getByRole("menuitemradio", { name: "Cc", exact: true }).click();

      const cc = page.getByRole("group", { name: "Cc", exact: true });
      expect(await to.getByRole("button", { name: address, exact: true }).count()).toBe(0);
      const moved = cc.getByRole("button", { name: address, exact: true });
      await moved.click();
      await menu.getByRole("menuitem", { name: "Remove" }).click();
      expect(await moved.count()).toBe(0);
      expect(await subject.inputValue()).toBe("Next workshop");
    } finally {
      await page.close();
    }
  },
  30_000,
);

it.each([
  ["desktop", "move"],
  ["desktop", "remove"],
  ["phone", "move"],
  ["phone", "remove"],
] as const)(
  "keeps keyboard focus in %s Write after recipient menu %s",
  async (device, action) => {
    const phone = device === "phone";
    const page = await browser!.newPage({
      viewport: { width: phone ? 390 : 1440, height: 900 },
      hasTouch: phone,
    });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?device=${device}`);
      await page.locator('html[data-ready="1"]').waitFor();
      const address = "workshop-coordinator@neighbourhood-classes.example";
      const to = page.getByRole("group", { name: "To", exact: true });
      const bcc = page.getByRole("group", { name: "Bcc", exact: true });
      const input = to.getByRole("combobox");
      await input.fill(address);
      await input.press("Enter");
      const toChip = to.getByRole("button", { name: address, exact: true });
      const bccChip = bcc.getByRole("button", { name: address, exact: true });
      const menu = page.getByRole("menu", { name: address, exact: true });
      if (action === "remove") {
        await toChip.click();
        await menu.getByRole("menuitemradio", { name: "Bcc", exact: true }).click();
      }
      const chip = action === "move" ? toChip : bccChip;
      await chip.press("Enter");
      await menu.waitFor();
      expect(
        await menu
          .getByRole("menuitemradio", { name: "To", exact: true })
          .and(page.locator(":focus"))
          .count(),
      ).toBe(1);
      if (action === "move") {
        await page.keyboard.press("Home");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
      } else {
        await page.keyboard.press("End");
      }
      await page.keyboard.press("Enter");
      expect(await menu.count()).toBe(0);
      expect(await chip.count()).toBe(0);
      const target = action === "move" ? bccChip : bcc.getByRole("combobox");
      expect(await target.and(page.locator(":focus")).count(), "focus stays with the recipients").toBe(1);
    } finally {
      await page.close();
    }
  },
  30_000,
);

it("shows the failed send with the studio's verdict and way back", async () => {
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(`${ORIGIN}/?state=draft&device=phone&send=failed`);
    await page.locator('html[data-ready="1"]').waitFor();
    const verdict = page.getByText("Not sent.", { exact: true });
    expect(await verdict.count()).toBe(1);
    expect(await verdict.isVisible()).toBe(true);
    expect(await verdict.evaluate((el) => el.tagName)).toBe("B");
    expect(
      await page
        .getByRole("status")
        .filter({ hasText: "Not sent. Sending did not work, but your draft is kept, so try again." })
        .count(),
    ).toBe(1);
  } finally {
    await page.close();
  }
}, 30_000);

it.each([
  ["en", "Not sent. Your mail server couldn't be reached. Retry the copy kept in Drafts."],
  ["de", "Nicht gesendet. Dein Mailserver war nicht erreichbar. Versuche es in den Entwürfen erneut."],
] as const)(
  "explains an unreachable mail server with the studio's retry wording (%s)",
  async (lang, sentence) => {
    const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    try {
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
      );
      await page.goto(`${ORIGIN}/?state=draft&device=phone&send=unreachable&lang=${lang}`);
      await page.locator('html[data-ready="1"]').waitFor();
      const message = page.getByRole("status").getByText(sentence, { exact: true });
      expect(await message.count()).toBe(1);
      expect(await message.isVisible()).toBe(true);
    } finally {
      await page.close();
    }
  },
  30_000,
);

for (const { width, height, zoom, face, modes } of [
  { width: 1440, height: 900, modes: ["reply", "reply-all", "forward", "new"] },
  { width: 390, height: 844, modes: ["reply", "reply-all", "forward", "new"] },
  { width: 390, height: 500, modes: ["forward", "new"] },
  ...["paper", "mono"].map((face) => ({ width: 1440, height: 700, zoom: "1.5", face, modes: ["reply"] })),
].map((config) => ({ zoom: "1", face: "paper", ...config }))) {
  for (const mode of modes) {
    it(`keeps the writing tools and caret visible in a long ${mode} at ${width}x${height} on ${face}`, async () => {
      const phone = width === 390;
      const page = await browser!.newPage({ viewport: { width, height }, hasTouch: phone });
      page.setDefaultTimeout(5_000);
      try {
        await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
        const params = new URLSearchParams({
          state: "draft",
          device: phone ? "phone" : "desktop",
          zoom,
          face,
        });
        if (mode !== "new") params.set("inline", mode);
        if (mode === "reply") params.set("overlimit", "1");
        await page.goto(`${ORIGIN}/?${params}`);
        await page.locator('html[data-ready="1"]').waitFor();
        const editor = page.locator(".oh-lettertext[contenteditable=true]");
        const marks = page.getByRole("toolbar", { name: "Formatting", exact: true });
        if (!(await marks.count())) await page.getByRole("button", { name: "Show formatting" }).click();
        await editor.click();
        await editor.press("End");
        const lines = Array.from(
          { length: 80 },
          (_, i) => `Workshop note ${i + 1}. The afternoon session has room for another table.`,
        );
        await editor.evaluate((el, text) => {
          const data = new DataTransfer();
          data.setData("text/plain", text);
          el.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
          );
        }, lines.join("\n"));
        expect(await editor.textContent()).toContain(lines.at(-1));
        const foot = page.getByRole("toolbar", { name: "Formatting and files" });
        const send = page.getByRole("button", { name: "Send", exact: true });
        const check = async (visibleHeight = height) => {
          // Let the reader align the growing sheet and the editor settle after the draft button wraps.
          await page.evaluate(
            () =>
              new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
          );
          const top = (await marks.boundingBox())!;
          const bottom = (await foot.boundingBox())!;
          const action = (await send.boundingBox())!;
          expect(top.y).toBeGreaterThanOrEqual(0);
          expect(bottom.y + bottom.height).toBeLessThanOrEqual(action.y);
          expect(action.y + action.height).toBeLessThanOrEqual(visibleHeight);
          const caret = await editor.evaluate(() => {
            const range = getSelection()!.getRangeAt(0).cloneRange();
            // WebKit can collapse just after a text node, where a zero-width range has no box.
            if (!range.getClientRects().length && range.startContainer.nodeType === Node.ELEMENT_NODE) {
              const previous = range.startContainer.childNodes[range.startOffset - 1];
              if (previous?.nodeType === Node.TEXT_NODE && previous.textContent?.length) {
                range.setStart(previous, previous.textContent.length - 1);
              }
            }
            const rect = range.getBoundingClientRect();
            return { y: rect.y, bottom: rect.bottom, height: rect.height };
          });
          const port = (await page.locator(".oh-composer-scroll").boundingBox())!;
          expect(caret.y).toBeGreaterThanOrEqual(port.y - 1);
          expect(caret.bottom).toBeLessThanOrEqual(port.y + port.height + 1);
          expect(
            await foot.locator("button").evaluateAll((buttons) =>
              buttons.every((button) => {
                const r = button.getBoundingClientRect();
                return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
              }),
            ),
          ).toBe(true);
          expect(caret.height).toBeGreaterThan(0);
          expect(caret.y).toBeGreaterThanOrEqual(top.y + top.height - 1);
          expect(caret.bottom).toBeLessThanOrEqual(bottom.y + 1);
        };
        await check();
        const toolbarTop = (await marks.boundingBox())!.y;
        await editor.press("Enter");
        await page.keyboard.type("See you there.");
        await check();
        expect((await marks.boundingBox())!.y).toBeCloseTo(toolbarTop, 0);
        const body = page.locator(".oh-composer-scroll");
        expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
        const signature = page.getByRole("button", { name: en.write.signature.editName, exact: true });
        expect(await signature.count()).toBe(1);
        expect(await signature.getAttribute("aria-expanded")).toBe("false");
        if (mode !== "new") {
          const history = page
            .locator(".oh-composer-meta")
            .getByRole("button", { name: en.write.history.show });
          expect(await history.count()).toBe(1);
          expect(await history.getAttribute("aria-expanded")).toBe("false");
        }
        if (phone && height === 844) {
          for (const room of [400, 260, 190]) {
            await page.evaluate((h) => {
              Object.defineProperty(visualViewport!, "height", { configurable: true, get: () => h });
              visualViewport!.dispatchEvent(new Event("resize"));
            }, room);
            await check(room);
          }
        }
        if (mode === "reply" && height === 900) {
          // The resting Send still accepts a person's press and explains the refusal.
          const action = (await send.boundingBox())!;
          await page.mouse.click(action.x + action.width / 2, action.y + action.height / 2);
          const refusal = page.getByText(/Too long to send/);
          const bounds = (await refusal.boundingBox())!;
          const controls = (await foot.boundingBox())!;
          expect(bounds.y + bounds.height).toBeLessThanOrEqual(controls.y + 1);
          expect(
            await refusal.evaluate((el) => {
              const r = el.getBoundingClientRect();
              return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            }),
          ).toBe(true);
        }
        if (phone && height === 844) {
          await page.evaluate((h) => {
            Object.defineProperty(visualViewport!, "height", { configurable: true, get: () => h });
            visualViewport!.dispatchEvent(new Event("resize"));
          }, height);
        }
        await signature.press("Enter", { timeout: 5_000 });
        await expect
          .poll(() => body.getByRole("textbox", { name: en.write.signature.label }).count(), {
            timeout: 5_000,
          })
          .toBe(1);
      } finally {
        await page.close();
      }
    }, 30_000);
  }
}

it.each([
  ["en", "You left this message open."],
  ["de", "Diese Nachricht war noch offen."],
] as const)(
  "explains how to keep a restored draft in %s",
  async (lang, note) => {
    const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?state=draft&device=phone&resumed&lang=${lang}`);
      await page.locator('html[data-ready="1"]').waitFor();
      expect(await page.getByText(note, { exact: true }).isVisible()).toBe(true);
    } finally {
      await page.close();
    }
  },
  30_000,
);

it.each([
  ["on its side", 844, 390, "device=foldl"],
  ["with text at 150 %", 390, 844, "device=phone&zoom=1.5"],
] as const)(
  "keeps a new letter's verbs clear of its files and format row on a phone %s",
  async (_how, width, height, query) => {
    const page = await browser!.newPage({ viewport: { width, height }, hasTouch: true });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?${query}`);
      await page.locator('html[data-ready="1"]').waitFor();
      const letter = page.getByRole("region", { name: en.write.letter, exact: true });
      await letter.locator(".oh-composer-foot").scrollIntoViewIfNeeded();
      const scroll = (await letter.locator("[data-reading-scroll]").boundingBox())!;
      const verbs = (await letter.locator(".oh-sheet-foot").boundingBox())!;
      const tools = (await letter.locator(".oh-composer-foot").boundingBox())!;
      expect(scroll.y + scroll.height, "the text runs under the verbs").toBeLessThanOrEqual(verbs.y + 1);
      expect(tools.y + tools.height, "the format row runs under the verbs").toBeLessThanOrEqual(verbs.y + 1);
      expect(verbs.y + verbs.height).toBeLessThanOrEqual(height);
    } finally {
      await page.close();
    }
  },
  30_000,
);

it("keeps the bar of a new German letter clear of the glass's end on a phone", async () => {
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?device=phone&lang=de`);
    await page.locator('html[data-ready="1"]').waitFor();
    const bar = (await page.getByRole("toolbar").last().boundingBox())!;
    expect(bar.x + bar.width).toBeLessThanOrEqual(390 - 16);
  } finally {
    await page.close();
  }
}, 30_000);

it.each([344, 390, 884])(
  "keeps Send and the editor above a keyboard at width %i",
  async (width) => {
    const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch: true });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?state=draft&device=${width <= 390 ? "phone" : "fold"}`);
      const letter = page.getByRole("region", { name: en.write.letter, exact: true });
      const editor = letter.getByRole("textbox", { name: en.write.text, exact: true });
      const send = letter.getByRole("button", { name: en.write.send, exact: true });
      await editor.focus();
      await page.evaluate(() => {
        const viewport = window.visualViewport!;
        Object.defineProperty(viewport, "height", { configurable: true, get: () => 400 });
        viewport.dispatchEvent(new Event("resize"));
      });
      await page.waitForFunction(() => {
        const pane = document.querySelector("[data-writing-keyboard]");
        return pane && pane.getBoundingClientRect().bottom <= 401;
      });
      await editor.press("End");
      await editor.press("Space");
      const action = (await send.boundingBox())!;
      const text = (await editor.boundingBox())!;
      expect(action.y).toBeGreaterThanOrEqual(0);
      expect(action.y + action.height).toBeLessThanOrEqual(400);
      expect(action.y).toBeGreaterThan(text.y);
      await expect
        .poll(() =>
          editor.evaluate((el) => {
            const range = getSelection()?.getRangeAt(0).cloneRange();
            range?.collapse(false);
            const caret = range?.getBoundingClientRect();
            const scroll = el.closest("[data-reading-scroll]")!.getBoundingClientRect();
            return Boolean(
              caret && caret.height > 0 && caret.top >= scroll.top - 1 && caret.bottom <= scroll.bottom + 1,
            );
          }),
        )
        .toBe(true);
      await expect.poll(() => letter.getByText("From", { exact: true }).isVisible()).toBe(true);
      expect(text.y).toBeLessThan(400);
      expect(await page.evaluate(() => scrollY)).toBe(0);
    } finally {
      await page.close();
    }
  },
  30_000,
);

it("edits and saves signature links and formatting for a new letter", async () => {
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?signature=1&device=phone`);
    const editor = page.locator(".oh-lettertext[contenteditable=true]");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    const url = "https://example.org/workshop";
    const revised = "https://example.org/calendar";
    const address = page.getByRole("textbox", { name: en.write.link.field });
    const apply = page.getByRole("button", { name: en.write.link.apply });
    const link = page.getByRole("button", { name: en.write.marks.link, exact: true });
    await link.click();
    await address.fill(url);
    await apply.click();
    expect(await editor.locator("a").getAttribute("href", { timeout: 1500 })).toBe(url);
    expect(await editor.locator("a").evaluate((el) => getComputedStyle(el).textDecorationLine)).toContain(
      "underline",
    );
    await page.keyboard.press("ControlOrMeta+k");
    expect(await address.inputValue()).toBe(url);
    await address.fill(revised);
    await apply.click();
    expect(await editor.locator("a").getAttribute("href")).toBe(revised);
    await link.click();
    await page.getByRole("button", { name: en.write.link.remove }).click();
    expect(await editor.locator("a").count()).toBe(0);

    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await editor.evaluate((el, text) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, revised);
    expect(await editor.locator("a").getAttribute("href", { timeout: 1500 })).toBe(revised);
    await page.keyboard.press("Enter");
    await page.keyboard.type(url + " ");
    const index = "https://example.org/index";
    await link.click();
    await address.fill(index);
    await apply.click();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.press("ControlOrMeta+i");
    await page.keyboard.type("Workshop");
    await page.getByRole("button", { name: en.write.marks.bullets }).click();

    const markup = (el: Element) =>
      Array.from(el.querySelectorAll("a,strong,em,ul,li,br"))
        .filter((node) => !node.classList.contains("ProseMirror-trailingBreak"))
        .map((node) => [node.tagName, node.getAttribute("href")]);
    const expected = await editor.evaluate(markup);
    for (const tag of ["STRONG", "EM", "UL", "LI", "BR"]) expect(expected).toContainEqual([tag, null]);
    expect(expected).toContainEqual(["A", url]);
    expect(expected).toContainEqual(["A", revised]);
    expect(expected).toContainEqual(["A", index]);
    /* The second picture under the editor is gone — the editor draws the signature as it is
       sent, so the surface above IS what the letter carries, and the save-and-reload below
       is what proves it stays so. */
    expect(
      await editor
        .locator("strong")
        .first()
        .evaluate((el) => Number(getComputedStyle(el).fontWeight)),
    ).toBeGreaterThan(500);
    expect(
      await editor
        .locator("em")
        .first()
        .evaluate((el) => getComputedStyle(el).fontStyle),
    ).toBe("italic");
    expect(
      await editor
        .locator("ul")
        .first()
        .evaluate((el) => getComputedStyle(el).listStyleType),
    ).toBe("disc");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.reload();
    expect(await editor.evaluate(markup)).toEqual(expected);
    await page.goto(`${ORIGIN}/?state=draft&device=phone`);
    const edit = page.getByRole("button", { name: en.write.signature.editFormattedName, exact: true });
    const words = await editor.textContent();
    expect(await edit.getAttribute("aria-expanded")).toBe("false");
    expect(await page.locator(".oh-composer-sigwords").textContent()).toContain("Workshop");
    await edit.click();
    const field = page.getByRole("textbox", { name: en.write.signature.label, exact: true });
    expect(await field.evaluate((element) => element === element.ownerDocument.activeElement)).toBe(true);
    expect(await field.textContent()).toContain("Workshop");
    expect(await field.locator("a,strong,em,ul").count()).toBe(0);
    expect(await page.locator(".oh-lettertext[contenteditable=true]").textContent()).toBe(words);
  } finally {
    await page.close();
  }
}, 30_000);

it("edits the link before the caret where two links meet, through the keyboard and the toolbar", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?signature=1&device=desktop`);
    const editor = page.locator(".oh-lettertext[contenteditable=true]");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    const first = "https://example.org/first";
    const second = "https://example.org/second";
    const changed = "https://example.org/changed";
    await editor.evaluate((el, markup) => {
      const data = new DataTransfer();
      data.setData("text/html", markup);
      data.setData("text/plain", "OneTwo");
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, `<a href="${first}">One</a><a href="${second}">Two</a>`);
    const hrefs = () =>
      editor.locator("a").evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute("href")]));
    await expect.poll(hrefs).toEqual([
      ["One", first],
      ["Two", second],
    ]);
    for (let i = 0; i < "Two".length; i += 1) await page.keyboard.press("ArrowLeft");

    const address = page.getByRole("textbox", { name: en.write.link.field });
    await page.keyboard.press("ControlOrMeta+k");
    expect(await address.inputValue(), "the dialog names the link before the caret").toBe(first);
    await address.fill(changed);
    await page.getByRole("button", { name: en.write.link.apply }).click();
    expect(await hrefs(), "Apply changes the link the dialog named").toEqual([
      ["One", changed],
      ["Two", second],
    ]);

    await page.getByRole("button", { name: en.write.marks.link, exact: true }).click();
    expect(await address.inputValue(), "the toolbar opens the same link").toBe(changed);
    await page.getByRole("button", { name: en.write.link.remove }).click();
    expect(await hrefs(), "Remove takes off the link the dialog named").toEqual([["Two", second]]);
    expect(await editor.textContent()).toContain("OneTwo");
  } finally {
    await page.close();
  }
}, 30_000);

it.each([390, 1440])(
  "keeps the signature toolbar above a long signature at %ipx",
  async (width) => {
    const phone = width === 390;
    const height = phone ? 844 : 900;
    const page = await browser!.newPage({ viewport: { width, height }, hasTouch: phone });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?signature=1&device=${phone ? "phone" : "desktop"}`);
      const editor = page.locator(".oh-lettertext[contenteditable=true]");
      await editor.click();
      await editor.press("End");
      await editor.evaluate((el) => {
        const data = new DataTransfer();
        data.setData(
          "text/plain",
          Array.from({ length: 80 }, (_, i) => `Workshop session ${i + 1}`).join("\n"),
        );
        el.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
        );
      });
      const scroll = page.locator(".oh-composer-scroll");
      expect((await scroll.boundingBox())!.height).toBeGreaterThan(height * 0.55);
      for (const room of phone ? [height, 350] : [height]) {
        if (room < height) {
          await page.evaluate((h) => {
            Object.defineProperty(visualViewport!, "height", { configurable: true, get: () => h });
            visualViewport!.dispatchEvent(new Event("resize"));
          }, room);
        }
        await expect
          .poll(() =>
            editor.evaluate((el, h) => {
              const port = el.closest(".oh-composer-scroll")!;
              const body = port.getBoundingClientRect();
              const bar = el
                .closest(".oh-composer-editor")!
                .querySelector('[role="toolbar"]')!
                .getBoundingClientRect();
              const caret = getSelection()!.getRangeAt(0).getBoundingClientRect();
              return (
                port.scrollTop > 0 &&
                bar.top >= 0 &&
                bar.bottom <= body.top + 1 &&
                body.bottom <= h + 1 &&
                caret.height > 0 &&
                caret.top >= body.top - 1 &&
                caret.bottom <= body.bottom + 1
              );
            }, room),
          )
          .toBe(true);
      }
    } finally {
      await page.close();
    }
  },
  30_000,
);

it("keeps a typing line, the refusal and the reply's controls above a keyboard with formatting open", async () => {
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?state=draft&device=phone&inline=reply&overlimit=1`);
    await page.locator('html[data-ready="1"]').waitFor();
    const editor = page.locator(".oh-lettertext[contenteditable=true]");
    if (!(await page.getByRole("toolbar", { name: "Formatting", exact: true }).count())) {
      await page.getByRole("button", { name: "Show formatting" }).click();
    }
    await editor.click();
    await editor.press("End");
    const lines = Array.from({ length: 80 }, (_, i) => `Workshop note ${i + 1}. Room for another table.`);
    await editor.evaluate((el, text) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, lines.join("\n"));
    const foot = page.getByRole("toolbar", { name: "Formatting and files" });
    const send = page.getByRole("button", { name: "Send", exact: true });
    const resize = async (h: number) => {
      await page.evaluate((room) => {
        Object.defineProperty(visualViewport!, "height", { configurable: true, get: () => room });
        visualViewport!.dispatchEvent(new Event("resize"));
      }, h);
      await page.evaluate(
        () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      );
    };
    /* The whole caret line is drawn and takes a finger: the point beside its middle is the editor's. */
    const typingLine = () =>
      editor.evaluate((el) => {
        const range = getSelection()!.getRangeAt(0).cloneRange();
        range.collapse(false);
        // WebKit can collapse just after a text node, where a zero-width range has no box.
        if (!range.getClientRects().length && range.startContainer.nodeType === Node.ELEMENT_NODE) {
          const previous = range.startContainer.childNodes[range.startOffset - 1];
          if (previous?.nodeType === Node.TEXT_NODE && previous.textContent?.length) {
            range.setStart(previous, previous.textContent.length - 1);
          }
        }
        const caret = range.getBoundingClientRect();
        const box = el.closest(".oh-composer-editor")!.getBoundingClientRect();
        const scroll = el.closest(".oh-composer-scroll")!.getBoundingClientRect();
        const hit = document.elementFromPoint(
          Math.max(caret.left - 2, box.left + 2),
          caret.top + caret.height / 2,
        );
        const hitEditor = el.contains(hit);
        return {
          visible:
            caret.height > 0 &&
            caret.top >= Math.max(box.top, scroll.top) - 1 &&
            caret.bottom <= Math.min(box.bottom, scroll.bottom) + 1 &&
            hitEditor,
          caret: [caret.top, caret.bottom],
          editor: [box.top, box.bottom],
          scroll: [scroll.top, scroll.bottom],
          hitEditor,
        };
      });
    const unreachable = (locator: typeof foot) =>
      locator.evaluateAll((all) =>
        all.flatMap((el) => {
          const r = el.getBoundingClientRect();
          const x = r.x + r.width / 2;
          const y = r.y + r.height / 2;
          const hit = document.elementFromPoint(x, y);
          return r.height > 0 && el.contains(hit)
            ? []
            : [
                {
                  name: el.getAttribute("aria-label") ?? el.textContent,
                  y,
                  height: r.height,
                  hit: hit?.className,
                },
              ];
        }),
      );

    await resize(105);
    await expect.poll(typingLine, { timeout: 1800 }).toMatchObject({ visible: true });
    expect(await unreachable(send)).toEqual([]);

    await resize(844);
    const action = (await send.boundingBox())!;
    await page.mouse.click(action.x + action.width / 2, action.y + action.height / 2);
    const refusal = page.getByText(/Too long to send/);
    await refusal.waitFor();
    // Tap back into the text to reopen the keyboard after pressing Send.
    await editor.focus();
    await editor.press("ControlOrMeta+End");
    for (const room of [260, 190]) {
      await resize(room);
      await expect.poll(typingLine, { timeout: 1800 }).toMatchObject({ visible: true });
      expect(await foot.locator("button").count()).toBeGreaterThan(0);
      expect(await unreachable(foot.locator("button")), `the reply's controls at ${room}`).toEqual([]);
      expect(await unreachable(refusal), `the refusal at ${room}`).toEqual([]);
      expect(await unreachable(send), `Send at ${room}`).toEqual([]);
    }
  } finally {
    await page.close();
  }
}, 30_000);

it("keeps the Send target and typing line visible in a 105 px keyboard viewport", async () => {
  const page = await browser!.newPage({ viewport: { width: 344, height: 780 }, hasTouch: true });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?state=draft&device=phone`);
    const editor = page.getByRole("textbox", { name: en.write.text, exact: true });
    const send = page.getByRole("button", { name: en.write.send, exact: true });
    await editor.focus();
    const resize = (height: number) =>
      page.evaluate((h) => {
        Object.defineProperty(visualViewport!, "height", { configurable: true, get: () => h });
        visualViewport!.dispatchEvent(new Event("resize"));
      }, height);
    await editor.press("End");
    await resize(105);
    const visible = () =>
      editor.evaluate((el) => {
        const scroller = el.closest("[data-reading-scroll]")!.getBoundingClientRect();
        const range = getSelection()?.getRangeAt(0).cloneRange();
        range?.collapse(false);
        const caret = range?.getBoundingClientRect();
        return Boolean(
          caret && caret.height > 0 && caret.top >= scroller.top - 1 && caret.bottom <= scroller.bottom + 1,
        );
      });
    const sendBottom = async () => {
      const box = (await send.boundingBox())!;
      return box.y + box.height;
    };
    await expect.poll(sendBottom, { timeout: 1800 }).toBeLessThanOrEqual(105);
    await expect.poll(visible, { timeout: 1800 }).toBe(true);
    await page.keyboard.insertText(" still here");
    await expect.poll(visible, { timeout: 1800 }).toBe(true);
    expect(await sendBottom()).toBeLessThanOrEqual(105);
    const draft = await editor.textContent();
    expect(draft).toContain("still here");
    await resize(780);
    await page.waitForFunction(() => !document.querySelector("[data-writing-keyboard]"));
    await expect.poll(() => editor.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await editor.textContent()).toBe(draft);
    expect(await page.evaluate(() => scrollY)).toBe(0);
  } finally {
    await page.close();
  }
}, 30_000);

it.each([390, 1440])(
  "keeps reply tools above the Send panel at %i px",
  async (width) => {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: phone });
    try {
      await page.setContent(await replyControlsPage(phone));
      const tools = page.getByRole("toolbar", { name: "Reply tools" });
      const actions = page.getByRole("toolbar", { name: "Letter actions" });
      // The scrollport clips the composer before the pill at every scroll position.
      const scroll = page.locator("[data-reading-scroll]");
      const [port, pill] = await Promise.all([scroll.boundingBox(), actions.boundingBox()]);
      expect(port!.y + port!.height).toBeLessThanOrEqual(pill!.y);
      for (const control of [
        tools.getByRole("button", { name: "Show formatting", exact: true }),
        tools.getByRole("button", { name: "Draft again", exact: true }),
        actions.getByRole("button", { name: "Send", exact: true }),
      ]) {
        if (phone) await control.tap({ trial: true, timeout: 3000 });
        else await control.click({ trial: true, timeout: 3000 });
      }
    } finally {
      await page.close();
    }
  },
  30_000,
);

for (const [width, height, room] of [
  [320, 667, 367],
  [375, 667, 367],
  [390, 844, 510],
  [430, 932, 570],
] as const) {
  for (const [lang, words] of [
    ["de", de],
    ["en", en],
  ] as const) {
    for (const scheme of ["light", "dark"]) {
      it.each(["draft", "reply"])(
        `keeps the %s caret and one action row above the keyboard at ${width}x${height} (${lang}, ${scheme})`,
        async (mode) => {
          const page = await browser!.newPage({
            viewport: { width, height },
            hasTouch: true,
            isMobile: true,
          });
          try {
            await page.route(`${ORIGIN}/**`, (route) =>
              route.fulfill({ contentType: "text/html", body: html }),
            );
            const inline = mode === "reply";
            const params = new URLSearchParams({ state: "draft", device: "phone", lang, scheme });
            if (inline) params.set("inline", mode);
            await page.goto(`${ORIGIN}/?${params}`);
            await page.locator('html[data-ready="1"]').waitFor();
            const editor = page.getByRole("textbox", {
              name: inline ? words.write.reply.text : words.write.text,
              exact: true,
            });
            const actions = page.getByRole("toolbar", {
              name: inline ? "Letter actions" : words.write.verbs,
              exact: true,
            });
            const field = inline
              ? page.getByRole("button", { name: words.write.reply.change, exact: true })
              : page.getByRole("textbox", { name: words.write.subject, exact: true });
            await editor.focus();

            const paste = (text: string) =>
              editor.evaluate((el, value) => {
                const data = new DataTransfer();
                data.setData("text/plain", value);
                el.dispatchEvent(
                  new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
                );
              }, text);
            await paste(Array.from({ length: 14 }, (_, i) => `Workshop entry ${i + 1}`).join("\n"));

            await page.evaluate((visibleHeight) => {
              Object.defineProperty(visualViewport!, "height", {
                configurable: true,
                get: () => visibleHeight,
              });
              visualViewport!.dispatchEvent(new Event("resize"));
            }, room);
            await page.evaluate(
              () =>
                new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
            );

            const check = async (step: string) => {
              await page.evaluate(
                () =>
                  new Promise<void>((done) =>
                    requestAnimationFrame(() => requestAnimationFrame(() => done())),
                  ),
              );
              const pill = (await actions.boundingBox())!;
              const buttons = await actions.getByRole("button").evaluateAll((elements) =>
                elements.map((el) => {
                  const r = el.getBoundingClientRect();
                  return {
                    top: r.top,
                    bottom: r.bottom,
                    left: r.left,
                    right: r.right,
                    hit: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
                  };
                }),
              );
              expect(buttons.length, step).toBeGreaterThan(1);
              for (const button of buttons) {
                expect(button.top, step).toBeCloseTo(buttons[0]!.top, 0);
                expect(button.left, step).toBeGreaterThanOrEqual(0);
                expect(button.right, step).toBeLessThanOrEqual(width);
                expect(button.bottom, step).toBeLessThanOrEqual(room);
                expect(button.hit, step).toBe(true);
              }
              expect(pill.y + pill.height, step).toBeGreaterThanOrEqual(room - 8);
              expect(pill.y + pill.height, step).toBeLessThanOrEqual(room + 1);
              const header = (await field.boundingBox())!;
              expect(header.y, step).toBeGreaterThanOrEqual(0);
              const typing = await editor.evaluate((el) => {
                const port = el.closest(".oh-composer-scroll")!.getBoundingClientRect();
                const selection = getSelection()!;
                const range = document.createRange();
                const { focusNode, focusOffset } = selection;
                range.setStart(focusNode!, focusOffset);
                range.collapse(true);
                if (!range.getClientRects().length) {
                  // Browsers can report the caret at an element boundary with no box of its own.
                  const next = focusNode?.childNodes[focusOffset];
                  const previous = focusNode?.childNodes[focusOffset - 1];
                  if (next instanceof Text && next.length) {
                    range.setStart(next, 0);
                    range.collapse(true);
                  } else if (previous instanceof Text && previous.length) {
                    range.setStart(previous, previous.length - 1);
                  }
                }
                // Empty lines have a break node in place of a text range.
                const breakNode = focusNode?.childNodes[focusOffset];
                const glyph = range.getBoundingClientRect();
                const caret =
                  !glyph.height && breakNode instanceof HTMLBRElement
                    ? breakNode.getBoundingClientRect()
                    : glyph;
                return {
                  top: caret.top,
                  bottom: caret.bottom,
                  height: caret.height,
                  portTop: port.top,
                  portBottom: port.bottom,
                  pageScroll: window.scrollY,
                  hit: el.contains(
                    document.elementFromPoint(
                      Math.min(caret.left + 1, port.right - 1),
                      caret.top + caret.height / 2,
                    ),
                  ),
                };
              });
              expect(typing.portTop, step).toBeGreaterThanOrEqual(header.y + header.height - 1);
              expect(typing.portBottom, step).toBeLessThanOrEqual(pill.y + 1);
              expect(typing.height, step).toBeGreaterThan(0);
              expect(typing.top, step).toBeGreaterThanOrEqual(Math.max(typing.portTop, 0) - 1);
              expect(typing.bottom, step).toBeLessThanOrEqual(typing.portBottom + 1);
              expect(typing.hit, step).toBe(true);
              expect(typing.pageScroll, step).toBe(0);
              return { header: header.y, pill: pill.y, editorBottom: typing.portBottom };
            };

            const opening = await check(`${mode}: keyboard opens`);
            for (let index = 1; index <= 18; index++) {
              await page.keyboard.press("Enter");
              await check(`${mode}: Enter before line ${index}`);
              const line =
                lang === "de"
                  ? `Notiz ${index}: Wir treffen uns im Atelier.`
                  : `Note ${index}: We will meet at the workshop.`;
              await page.keyboard.insertText(line);
              expect(await editor.textContent()).toContain(line);
              expect(await check(`${mode}: typed line ${index}`)).toEqual(opening);
            }
            await paste("One more entry\nAnd a final line");
            expect(await editor.textContent()).toContain("And a final line");
            expect(await check(`${mode}: multiline paste`)).toEqual(opening);
          } finally {
            await page.close();
          }
        },
        45_000,
      );
    }
  }
}

it.each(["in separate frames", "in the same frame"] as const)(
  "keeps the draft above the native keyboard before and after the WebView resizes %s",
  async (resizeOrder) => {
    const page = await browser!.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?state=draft&device=phone&native=1&lang=de&scheme=dark`);
      await page.locator('html[data-ready="1"]').waitFor();
      const editor = page.getByRole("textbox", { name: de.write.text, exact: true });
      const actions = page.getByRole("toolbar", { name: de.write.verbs, exact: true });
      await editor.focus();
      await editor.press("End");
      const settleViewport = () =>
        page.evaluate(
          () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
        );
      await page.evaluate(() => document.dispatchEvent(new CustomEvent("test-keyboard", { detail: 344 })));
      await settleViewport();
      const bottom = async () => {
        const bounds = (await actions.boundingBox())!;
        return bounds.y + bounds.height;
      };
      await expect.poll(bottom).toBeLessThanOrEqual(501);
      expect(await bottom()).toBeGreaterThanOrEqual(492);
      // Android can also resize the layout while reporting the same keyboard through the host.
      if (resizeOrder === "in separate frames") {
        await page.setViewportSize({ width: 390, height: 500 });
        await settleViewport();
        expect(await bottom()).toBeGreaterThanOrEqual(492);
        expect(await bottom()).toBeLessThanOrEqual(501);
      }
      await page.setViewportSize({ width: 430, height: 500 });
      await settleViewport();
      expect(await bottom()).toBeGreaterThanOrEqual(492);
      expect(await bottom()).toBeLessThanOrEqual(501);
      await page.keyboard.insertText(" Ein weiterer Satz.");
      const caret = await editor.evaluate(() => getSelection()!.getRangeAt(0).getBoundingClientRect().bottom);
      expect(caret).toBeLessThan((await actions.boundingBox())!.y);
      await page.evaluate(() => document.dispatchEvent(new CustomEvent("test-keyboard", { detail: 0 })));
      await page.setViewportSize({ width: 430, height: 844 });
      await expect.poll(bottom).toBeGreaterThan(800);
      expect(await editor.textContent()).toContain("Ein weiterer Satz.");
      await page.evaluate(() => document.dispatchEvent(new CustomEvent("test-keyboard", { detail: 344 })));
      await expect.poll(bottom).toBeLessThanOrEqual(501);
      expect(await bottom()).toBeGreaterThanOrEqual(492);
    } finally {
      await page.close();
    }
  },
  30_000,
);

it.each([
  ["de", de],
  ["en", en],
] as const)(
  "keeps the Back button named with a compact keyboard viewport (%s)",
  async (lang, words) => {
    const page = await browser!.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?state=draft&device=phone&lang=${lang}`);
      await page.locator('html[data-ready="1"]').waitFor();
      const back = page.getByRole("button", { name: words.write.back, exact: true });
      expect(await back.isVisible()).toBe(true);
      await page.getByRole("textbox", { name: words.write.text, exact: true }).focus();
      await page.evaluate(() => {
        Object.defineProperty(visualViewport!, "height", { configurable: true, get: () => 180 });
        visualViewport!.dispatchEvent(new Event("resize"));
      });
      await page.locator("[data-writing-compact]").waitFor();
      expect(await back.isVisible()).toBe(true);
    } finally {
      await page.close();
    }
  },
  30_000,
);

it("keeps German send actions reachable when large text and the keyboard reduce their room", async () => {
  const page = await browser!.newPage({
    viewport: { width: 320, height: 667 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?state=draft&device=phone&zoom=1.5&lang=de&scheme=dark`);
    await page.locator('html[data-ready="1"]').waitFor();
    await page.getByRole("textbox", { name: de.write.text, exact: true }).focus();
    const resize = (h: number) =>
      page.evaluate((height) => {
        Object.defineProperty(visualViewport!, "height", { configurable: true, get: () => height });
        visualViewport!.dispatchEvent(new Event("resize"));
      }, h);
    await resize(280);
    const actions = page.getByRole("toolbar", { name: de.write.verbs, exact: true });
    const send = actions.getByRole("button", { name: de.write.send, exact: true });
    await expect
      .poll(async () => {
        const r = (await send.boundingBox())!;
        return r.y + r.height;
      })
      .toBeLessThanOrEqual(280);
    await send.click({ trial: true });
    const more = actions.getByRole("button", { name: frameDe.frame.dock.more, exact: true });
    const sendBox = (await send.boundingBox())!;
    const moreBox = (await more.boundingBox())!;
    expect(moreBox.y).toBeCloseTo(sendBox.y, 0);
    expect(moreBox.x + moreBox.width).toBeLessThanOrEqual(320);
    await more.click();
    // Moving focus to More can dismiss the system keyboard.
    await resize(667);
    const menu = page.getByRole("menu", { name: frameDe.frame.dock.more, exact: true });
    await menu.getByRole("menuitem", { name: de.write.discard, exact: true }).click({ trial: true });
    await menu.getByRole("menuitem", { name: de.write.later.verb, exact: true }).click();
    await page.getByRole("dialog", { name: de.write.later.title, exact: true }).waitFor();
  } finally {
    await page.close();
  }
}, 30_000);

async function openKeyboardComposer(page: Page, platform = "Linux x86_64", fixture = html) {
  await page.addInitScript((name) => {
    Object.defineProperty(navigator, "platform", { get: () => name });
    Object.defineProperty(navigator, "userAgent", { get: () => name });
  }, platform);
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: fixture }));
  await page.goto(`${ORIGIN}/?help&state=marks`);
  await page.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 5000 });
}

const hints = (page: Page) => page.locator("[data-held-shortcuts] kbd:visible");
const sendHint = (page: Page) =>
  page.getByRole("button", { name: "Send", exact: true }).getByText(/^(Ctrl|⌘) ?↵$/);

it.each([
  { platform: "Linux x86_64", mod: "Control" },
  { platform: "MacIntel", mod: "Meta" },
])("$mod held alone reveals quiet chips and release or blur clears them", async ({ platform, mod }) => {
  const page = await browser!.newPage({ reducedMotion: "reduce" });
  try {
    await openKeyboardComposer(page, platform);
    const send = page.getByRole("button", { name: "Send", exact: true });
    const box = await send.boundingBox();
    await page.keyboard.down(mod);
    expect(await hints(page).count()).toBe(0);
    await expect.poll(() => hints(page).count()).toBeGreaterThan(0);
    expect(await hints(page).first().getAttribute("aria-hidden")).toBe("true");
    expect(
      await hints(page)
        .first()
        .evaluate((key) => getComputedStyle(key.parentElement!).animationName),
    ).toBe("none");
    expect(await send.boundingBox()).toEqual(box);
    await page.keyboard.up(mod);
    await expect.poll(() => hints(page).count()).toBe(0);
    await page.keyboard.down(mod);
    await expect.poll(() => hints(page).count()).toBeGreaterThan(0);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect.poll(() => hints(page).count()).toBe(0);
    await page.keyboard.up(mod);
  } finally {
    await page.close();
  }
});

it("a shortcut pressed during the hold never reveals the chips", async () => {
  const page = await browser!.newPage();
  try {
    await openKeyboardComposer(page);
    const bold = page.getByRole("button", { name: "Bold", exact: true });
    const pressed = await bold.getAttribute("aria-pressed");
    await page.evaluate(() => {
      const layer = document.querySelector(".fr-keyboard-cues")!;
      new MutationObserver(() => {
        if (layer.hasAttribute("data-held-shortcuts")) layer.setAttribute("data-reveal-seen", "");
      }).observe(layer, { attributeFilter: ["data-held-shortcuts"] });
    });
    await page.keyboard.down("Control");
    await page.keyboard.press("b");
    await expect.poll(() => bold.getAttribute("aria-pressed")).toBe(pressed === "true" ? "false" : "true");
    await page.waitForTimeout(600);
    expect(await page.locator("[data-reveal-seen]").count()).toBe(0);
    expect(await hints(page).count()).toBe(0);
    await page.keyboard.up("Control");
  } finally {
    await page.close();
  }
});

it("Send shows its key just while composing", async () => {
  const page = await browser!.newPage();
  try {
    await openKeyboardComposer(page);
    const send = page.getByRole("button", { name: "Send", exact: true });
    const discard = page.getByRole("button", { name: "Discard", exact: true });
    expect(await send.getAttribute("aria-keyshortcuts")).toBe("Control+Enter");
    expect(await discard.getAttribute("aria-keyshortcuts")).toBeNull();
    await page.getByRole("textbox", { name: "Subject", exact: true }).focus();
    expect(await sendHint(page).evaluate((chip) => getComputedStyle(chip).opacity)).toBe("0.6");
    const focusedBounds = await send.boundingBox();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    expect(await sendHint(page).evaluate((chip) => getComputedStyle(chip).opacity)).toBe("0");
    expect(await send.boundingBox()).toEqual(focusedBounds);
  } finally {
    await page.close();
  }
});

it("a touch-only screen shows neither the focused Send hint nor held chips", async () => {
  const page = await browser!.newPage({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 1024, height: 768 },
  });
  try {
    await openKeyboardComposer(page);
    await page.getByRole("textbox", { name: "Subject", exact: true }).focus();
    expect(await sendHint(page).isVisible()).toBe(false);
    await page.keyboard.down("Control");
    await page.waitForTimeout(600);
    expect(await hints(page).count()).toBe(0);
    await page.keyboard.up("Control");
  } finally {
    await page.close();
  }
});

it("the formatter’s tooltip and the shortcut sheet use the same binding", async () => {
  const page = await browser!.newPage({ viewport: { width: 800, height: 900 } });
  page.setDefaultTimeout(4000);
  try {
    await openKeyboardComposer(page);
    const bold = page.getByRole("button", { name: "Bold", exact: true });
    expect(await bold.getAttribute("aria-keyshortcuts")).toMatch(/Control\+b/i);
    await bold.hover();
    const tooltip = page.locator(".oh-tip[data-on]");
    await tooltip.waitFor({ timeout: 2500 });
    expect(await tooltip.locator(".oh-tip-words").textContent()).toBe("Bold");
    expect(await tooltip.locator("kbd").textContent()).toBe("CtrlB");
    await page.getByRole("textbox", { name: "Subject", exact: true }).focus();
    await page.keyboard.press("?");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(await help.count()).toBe(0);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("?");
    await help.waitFor();
    await help.getByRole("heading", { name: "Composer" }).waitFor();
    expect(await help.getByText("Bold", { exact: true }).count()).toBe(1);
    expect(
      await help.getByText("Undo typing", { exact: true }).locator("..").locator("kbd").allTextContents(),
    ).toEqual(expect.arrayContaining(["Ctrl", "z"]));
    expect(
      await help.getByText("Redo typing", { exact: true }).locator("..").locator("kbd").allTextContents(),
    ).toEqual(expect.arrayContaining(["Ctrl", "⇧", "z"]));
    const leave = help.getByText("Keep as draft", { exact: true }).locator("..");
    expect(await leave.locator("kbd").textContent()).toBe("esc");
    await page.keyboard.press("Escape");
    await help.waitFor({ state: "hidden" });
  } finally {
    await page.close();
  }
});

it.each([
  { platform: "Linux x86_64", mod: "Control" },
  { platform: "MacIntel", mod: "Meta" },
])("keeps editor Alt shortcuts working and out of the sheet with $mod", async ({ platform, mod }) => {
  const page = await browser!.newPage({ viewport: { width: 1032, height: 900 } });
  try {
    await openKeyboardComposer(page, platform);
    const editor = page.locator(".tiptap");
    await editor.focus();
    await page.keyboard.press(`${mod}+Alt+1`);
    expect(await editor.locator("h1").count()).toBe(1);
    await page.keyboard.press(`${mod}+Alt+Shift+c`);
    expect(await editor.locator("pre").count()).toBe(1);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("?");
    const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await sheet.getByRole("heading", { name: "Composer" }).waitFor();
    const caps = await sheet.locator("kbd").allTextContents();
    expect(caps).not.toContain("Alt");
    expect(caps).not.toContain("⌥");
    expect(await sheet.locator(".oh-keyhelp-label").allTextContents()).toEqual(
      expect.arrayContaining([
        "Bold",
        "Italic",
        "Underline",
        "Strikethrough",
        "Inline code",
        "Bulleted list",
        "Numbered list",
        "Quote",
        "Link",
        "Undo typing",
        "Redo typing",
      ]),
    );
  } finally {
    await page.close();
  }
});

it.each([1032, 1440])(
  "the idle Paper footer draws exactly as it does without the Send hint at %i px",
  async (width) => {
    const context = await browser!.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    try {
      const picture = async (fixture: string) => {
        const page = await context.newPage();
        await openKeyboardComposer(page, "Linux x86_64", fixture);
        await page.evaluate(() => (document.activeElement as HTMLElement).blur());
        await page.evaluate(() => document.fonts.ready);
        return page.getByRole("toolbar", { name: en.write.verbs }).screenshot({ animations: "disabled" });
      };
      // With the cue's styles disabled before first paint, the kit uses the normal Paper footer.
      const original = await picture(html.replaceAll("[data-shortcut-send]", "[data-cue-disabled]"));
      expect((await picture(html)).equals(original)).toBe(true);
    } finally {
      await context.close();
    }
  },
);

it.each([1032, 1440])("Send receives a press on its chip while focus leaves at %i px", async (width) => {
  const page = await browser!.newPage({ viewport: { width, height: 900 } });
  try {
    await openKeyboardComposer(page);
    await page.getByRole("textbox", { name: "Subject", exact: true }).focus();
    const send = page.getByRole("button", { name: "Send", exact: true });
    const before = await send.boundingBox();
    const key = (await sendHint(page).boundingBox())!;
    const x = key.x + key.width / 2;
    const y = key.y + key.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
    expect(await send.boundingBox()).toEqual(before);
    await page.mouse.up();
    expect(await page.locator("[data-letter-sent]").count()).toBe(1);
  } finally {
    await page.close();
  }
});

it.each([
  { width: 390, hasTouch: false },
  { width: 390, hasTouch: true },
  { width: 1024, hasTouch: true },
])("the shortcut sheet stays closed at $width px with touch $hasTouch", async ({ width, hasTouch }) => {
  const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch, isMobile: hasTouch });
  try {
    await openKeyboardComposer(page);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("?");
    expect(await page.getByRole("dialog", { name: "Keyboard shortcuts" }).count()).toBe(0);
  } finally {
    await page.close();
  }
});

it.each([
  { width: 1032, minimum: 1 },
  { width: 1440, minimum: 3 },
])(
  "held formatting keys keep clear of other chips and control labels at $width px",
  async ({ width, minimum }) => {
    const page = await browser!.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    try {
      await openKeyboardComposer(page);
      await page.keyboard.down("Control");
      await expect.poll(() => hints(page).count()).toBeGreaterThanOrEqual(minimum);
      const collision = await hints(page).evaluateAll((chips) => {
        const labels = [...document.querySelectorAll("button span, button kbd")].flatMap((element) => {
          if (
            !element.getClientRects().length ||
            getComputedStyle(element).opacity === "0" ||
            ![...element.childNodes].some(
              (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
            )
          )
            return [];
          const text = document.createRange();
          text.selectNodeContents(element);
          return [...text.getClientRects()];
        });
        const rects = chips.map((chip) => chip.getBoundingClientRect());
        const overlaps = (a: DOMRect, b: DOMRect) =>
          a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        return rects.some((rect, i) =>
          [...labels, ...rects.slice(i + 1)].some((other) => overlaps(rect, other)),
        );
      });
      expect(collision).toBe(false);
      await page.keyboard.up("Control");
    } finally {
      await page.close();
    }
  },
);

it.each([
  { width: 390, device: "phone" },
  { width: 1440, device: "desktop" },
])(
  "tabs through the writing and sending controls on $device",
  async ({ width, device }) => {
    const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch: device === "phone" });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?state=draft&device=${device}`);
      await page.locator('html[data-ready="1"]').waitFor();
      await page.getByRole("button", { name: en.write.signature.editName, exact: true }).click();
      const remove = page.getByRole("button", { name: en.write.signature.remove, exact: true });
      await remove.focus();

      for (const name of [
        /^Attach/,
        en.write.marks.show,
        en.write.marks.emoji,
        en.write.draft.letterVerb,
        en.write.send,
        en.write.later.verb,
        en.write.discard,
      ]) {
        await page.keyboard.press("Tab");
        const control = page.getByRole("button", { name, exact: true });
        expect(await control.evaluate((el) => el === document.activeElement), String(name)).toBe(true);
      }
    } finally {
      await page.close();
    }
  },
  30_000,
);

it.each([510, 844])(
  "opens Cc and Bcc on the first tap after choosing a recipient at %i px",
  async (height) => {
    const page = await browser!.newPage({ viewport: { width: 390, height }, hasTouch: true });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?state=suggest&device=phone`);
      await page.locator('html[data-ready="1"]').waitFor();

      const to = page.getByRole("combobox", { name: en.write.to, exact: true });
      await to.fill("ben", { timeout: 5_000 });
      const suggestions = page.getByRole("listbox", { name: en.write.suggestions, exact: true });
      await suggestions.getByRole("option").filter({ hasText: "Ben Arnold" }).tap({ timeout: 5_000 });
      const recipient = page.getByRole("group", { name: en.write.to, exact: true }).getByText("Ben Arnold");
      expect(await recipient.isVisible()).toBe(true);
      expect(await to.evaluate((el) => el === document.activeElement)).toBe(true);

      await page.getByRole("button", { name: en.write.more, exact: true }).tap();
      for (const name of [en.write.cc, en.write.bcc]) {
        expect(await page.getByRole("combobox", { name, exact: true }).isVisible()).toBe(true);
      }
      expect(await recipient.isVisible()).toBe(true);
    } finally {
      await page.close();
    }
  },
  30_000,
);

it.each([false, true])(
  "keeps the conversation still under a wheel over an open reply's text, which scrolls only itself (long reply: %s)",
  async (long) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?state=draft&inline=reply`);
      await page.locator('html[data-ready="1"]').waitFor();
      const port = page.locator("[data-reading-scroll]");
      const text = page.locator(".rd-reply .oh-composer-scroll");
      await page.locator(".oh-lettertext[contenteditable=true]").click();
      await page.keyboard.type("Tuesday works.");
      if (long) for (let i = 0; i < 30; i++) await page.keyboard.press("Enter");
      await port.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const end = await port.evaluate((el) => el.scrollTop);
      expect(end, "the letter above the reply runs past the column").toBeGreaterThan(300);
      const room = await text.evaluate((el) => el.scrollHeight - el.clientHeight);
      if (long) expect(room, "the long reply's text scrolls inside itself").toBeGreaterThan(300);
      await text.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const box = (await text.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -300);
      if (long) await expect.poll(() => text.evaluate((el) => el.scrollTop)).toBe(room - 300);
      await page.mouse.wheel(0, -5000);
      if (long) await expect.poll(() => text.evaluate((el) => el.scrollTop)).toBe(0);
      // A wheel past the text's first line stops there: it never carries on into the letters.
      await page.waitForTimeout(400);
      await page.mouse.wheel(0, -300);
      await page.evaluate(
        () => new Promise<void>((done) => setTimeout(() => requestAnimationFrame(() => done()), 400)),
      );
      expect(
        await port.evaluate((el) => el.scrollTop),
        "the letters moved under a wheel over the reply",
      ).toBe(end);
    } finally {
      await page.close();
    }
  },
  30_000,
);

it("leaves the conversation where the person scrolled it when the open reply's writing box resizes", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?state=draft&inline=reply`);
    await page.locator('html[data-ready="1"]').waitFor();
    const port = page.locator("[data-reading-scroll]");
    const editor = page.locator(".oh-lettertext[contenteditable=true]");
    await editor.click();
    await editor.press("End");
    for (let i = 0; i < 30; i++) await page.keyboard.press("Enter");
    await page.keyboard.type("The last line of a long reply.");
    await port.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const box = (await port.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 120);
    await page.mouse.wheel(0, -400);
    await expect
      .poll(() => port.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
      .toBe(400);
    const read = await port.evaluate((el) => el.scrollTop);
    // The window grows: the writing box, capped by the window's height, grows with it.
    const before = await page.locator(".rd-reply .oh-composer-editor").evaluate((el) => el.clientHeight);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect
      .poll(() => page.locator(".rd-reply .oh-composer-editor").evaluate((el) => el.clientHeight))
      .toBeGreaterThan(before);
    await page.evaluate(
      () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    );
    expect(await port.evaluate((el) => el.scrollTop), "the letters stay where the person reads").toBe(read);
  } finally {
    await page.close();
  }
}, 30_000);

describe("editing and scheduling in Write", () => {
  const words = en.write;
  async function inWrite(
    run: (page: Page) => Promise<void>,
    { width = 1440, reply = false, draft = false, query = "" } = {},
  ) {
    const phone = width === 390;
    const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch: phone });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(
        `${ORIGIN}/?state=${draft ? "draft" : "blank"}&device=${phone ? "phone" : "desktop"}${reply ? "&inline=reply&long-quote" : ""}${query}`,
      );
      await page.locator('html[data-ready="1"]').waitFor();
      await run(page);
    } finally {
      await page.close();
    }
  }

  const editorOf = (page: Page) => page.locator(".oh-lettertext[contenteditable=true]");
  const focused = (page: Page) => page.locator(":focus");
  const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

  // Give the action panel a known width without relying on the shell's column proportions.
  async function constrainActionsAtNarrowWidth(page: Page) {
    await page.addStyleTag({
      content: "@media (max-width: 960px) { .write-verbs { max-inline-size: 160px; } }",
    });
  }

  it("opens a compact desktop Link panel beside its toolbar button and applies with Enter", async () => {
    await inWrite(async (page) => {
      const editor = editorOf(page);
      await editor.click();
      await page.keyboard.insertText("Workshop");
      for (const _ of "Workshop") await page.keyboard.press("Shift+ArrowLeft");
      expect(await editor.evaluate(() => getSelection()?.toString())).toBe("Workshop");
      const trigger = button(page, words.marks.link);
      await trigger.click();
      const panel = page.getByRole("dialog", { name: words.link.title, exact: true });
      const address = panel.getByRole("textbox", { name: words.link.field });
      const apply = panel.getByRole("button", { name: words.link.apply });
      const anchor = (await trigger.boundingBox())!;
      const box = (await panel.boundingBox())!;
      expect(box.width).toBeLessThanOrEqual(400);
      expect(Math.abs(box.x - anchor.x)).toBeLessThan(40);
      expect(Math.abs(box.y - (anchor.y + anchor.height))).toBeLessThan(24);
      expect(await panel.getByRole("heading").count()).toBe(0);
      expect(await panel.evaluate((el) => el.parentElement!.querySelector("[data-dim]") === null)).toBe(true);
      expect(Math.abs((await address.boundingBox())!.y - (await apply.boundingBox())!.y)).toBeLessThan(4);
      expect(await address.evaluate((el) => el === document.activeElement)).toBe(true);
      await address.fill("example.org/workshop");
      await page.keyboard.press("Enter");
      expect(await panel.count()).toBe(0);
      expect(await editor.getByRole("link", { name: "Workshop", exact: true }).getAttribute("href")).toBe(
        "https://example.org/workshop",
      );
      expect(await editor.evaluate((el) => el === document.activeElement)).toBe(true);

      await page.keyboard.press("ArrowRight");
      await trigger.click();
      const remove = panel.getByRole("button", { name: words.link.remove });
      expect(await address.inputValue()).toBe("https://example.org/workshop");
      expect(Math.abs((await address.boundingBox())!.y - (await remove.boundingBox())!.y)).toBeLessThan(4);
      await remove.click();
      expect(await panel.count()).toBe(0);
      expect(await editor.locator("a").count()).toBe(0);
      expect(await editor.textContent()).toBe("Workshop");
      expect(await editor.evaluate((el) => el === document.activeElement)).toBe(true);
    });
  });

  it("keeps the text when closing the desktop Link panel with Escape or an outside click", async () => {
    await inWrite(
      async (page) => {
        const german = de.write;
        const editor = editorOf(page);
        const panel = page.getByRole("dialog", { name: german.link.title, exact: true });
        const address = panel.getByRole("textbox", { name: german.link.field });
        await editor.click();
        await page.keyboard.insertText("Werkstatt");
        for (const _ of "Werkstatt") await page.keyboard.press("Shift+ArrowLeft");
        expect(await editor.evaluate(() => getSelection()?.toString())).toBe("Werkstatt");
        const selection = await editor.evaluate(() => {
          const rect = getSelection()!.getRangeAt(0).getBoundingClientRect();
          return { left: rect.left, bottom: rect.bottom };
        });
        await page.keyboard.press("ControlOrMeta+k");
        const box = (await panel.boundingBox())!;
        expect(box.width).toBeLessThanOrEqual(400);
        expect(Math.abs(box.x - selection.left)).toBeLessThan(100);
        expect(Math.abs(box.y - selection.bottom)).toBeLessThan(30);
        await address.fill("example.org/workshop");
        await page.keyboard.press("Escape");
        expect(await panel.count()).toBe(0);
        expect(await editor.textContent()).toBe("Werkstatt");
        expect(await editor.locator("a").count()).toBe(0);
        expect(await editor.evaluate((el) => el === document.activeElement)).toBe(true);
        expect(await editor.evaluate(() => getSelection()!.toString())).toBe("Werkstatt");

        await page.keyboard.press("ControlOrMeta+k");
        await address.waitFor();
        await page.mouse.click(box.x - 16, box.y + 10);
        expect(await panel.count()).toBe(0);
        expect(await editor.textContent()).toBe("Werkstatt");
        expect(await editor.evaluate((el) => el === document.activeElement)).toBe(true);
      },
      { query: "&lang=de" },
    );
  });

  async function writeLinkLabel(page: Page) {
    await editorOf(page).click();
    await page.keyboard.insertText("Read the workshop");
    for (const _ of "workshop") await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("ControlOrMeta+k");
    return page.getByRole("textbox", { name: words.link.field });
  }

  it("updates the whole existing link with Enter after an inline refusal", async () => {
    await inWrite(async (page) => {
      const address = await writeLinkLabel(page);
      const apply = button(page, words.link.apply);
      const editor = editorOf(page);
      const link = editor.getByRole("link", { name: "workshop", exact: true });
      const first = "https://example.org/first";
      const corrected = "https://example.org/corrected";
      await address.fill(first);
      await apply.click();
      expect(await link.getAttribute("href")).toBe(first);
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ControlOrMeta+k");
      expect(await address.inputValue({ timeout: 2000 })).toBe(first);
      await address.fill("file:///notes");
      await apply.click();
      expect(await page.getByText(words.link.refused, { exact: true }).isVisible()).toBe(true);
      expect(await link.getAttribute("href")).toBe(first);
      await address.fill(corrected);
      await page.keyboard.press("Enter");
      expect(await address.count()).toBe(0);
      expect(await link.getAttribute("href")).toBe(corrected);
      expect(await editor.textContent()).toBe("Read the workshop");
    });
  });

  it.each(["Enter", "Apply"])(
    "normalizes a bare link destination and refuses an unsupported scheme through %s",
    async (action) => {
      await inWrite(async (page) => {
        const address = await writeLinkLabel(page);
        const submit =
          action === "Enter"
            ? () => page.keyboard.press("Enter")
            : () => button(page, words.link.apply).click();
        await address.fill("file:///notes");
        await submit();
        expect(await page.getByText(words.link.refused, { exact: true }).isVisible()).toBe(true);
        await address.fill("example.org/workshop");
        await submit();
        expect(await address.count()).toBe(0);
        expect(await editorOf(page).getByRole("link", { name: "workshop" }).getAttribute("href")).toBe(
          "https://example.org/workshop",
        );
      });
    },
  );

  it.each([
    [1440, "Edit"],
    [1440, "Reset"],
    [390, "Edit"],
    [390, "Reset"],
  ] as const)("reveals the quote caret at %ipx after %s", async (width, action) => {
    await inWrite(
      async (page) => {
        const editor = editorOf(page);
        await editor.click();
        await page.keyboard.insertText("The reply stays here.");
        await button(page, words.history.show).click();
        const quote = editor.locator(".write-history-block");
        await quote.waitFor();
        const port = page.locator(".rd-reply .oh-composer-scroll");
        const toEnd = () =>
          port.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
          });
        const press = async (name: string) => {
          const control = button(page, name);
          if (width === 390) await control.tap();
          else await control.click();
        };
        if (action === "Reset") {
          await press(words.history.edit);
          await page.keyboard.insertText("Temporary words. ");
          expect(await quote.textContent()).toContain("Temporary words.");
        }
        await toEnd();
        expect(await port.evaluate((el) => el.scrollTop)).toBeGreaterThan(300);
        await press(action);
        await expect
          .poll(() =>
            quote.evaluate((el) => {
              const selection = document.getSelection();
              if (!selection?.isCollapsed || !el.contains(selection.focusNode)) return false;
              const caret = selection.getRangeAt(0).getBoundingClientRect();
              const scrollport = el.closest(".oh-composer-scroll")!.getBoundingClientRect();
              return caret.height > 0 && caret.top >= scrollport.top && caret.bottom <= scrollport.bottom;
            }),
          )
          .toBe(true);
        expect(await editor.textContent()).toContain("The reply stays here.");
        if (action === "Reset") expect(await quote.textContent()).not.toContain("Temporary words.");
      },
      { width, reply: true },
    );
  });

  async function writeAtEmojiCaret(page: Page) {
    const editor = editorOf(page);
    await editor.click();
    await page.keyboard.insertText("Hello world");
    const caret = await editor
      .locator("p")
      .first()
      .evaluate((line) => {
        const range = document.createRange();
        range.setStart(line.firstChild!, "Hello ".length);
        range.collapse(true);
        const rect = range.getBoundingClientRect();
        return { x: rect.left, y: rect.top + rect.height / 2 };
      });
    await page.mouse.click(caret.x, caret.y);
    await expect.poll(() => page.evaluate(() => document.getSelection()?.anchorOffset)).toBe("Hello ".length);
    return editor;
  }

  async function openEmojiByKeyboard(page: Page) {
    const trigger = button(page, words.marks.emoji);
    for (let step = 0; step < 12 && !(await trigger.and(focused(page)).count()); step++) {
      await page.keyboard.press("Tab");
    }
    expect(await trigger.and(focused(page)).count()).toBe(1);
    await page.keyboard.press("Enter");
    return trigger;
  }

  it("chooses an emoji from another row by keyboard and restores focus on insert and Escape", async () => {
    await inWrite(async (page) => {
      const editor = await writeAtEmojiCaret(page);
      const trigger = await openEmojiByKeyboard(page);
      expect(await focused(page).getAttribute("aria-label")).toBe("smile");
      await page.keyboard.press("ArrowRight");
      expect(await focused(page).getAttribute("aria-label")).toBe("grin");
      await page.keyboard.press("ArrowDown");
      expect(await focused(page).getAttribute("aria-label")).toBe("party");
      await page.keyboard.press("End");
      expect(await focused(page).getAttribute("aria-label")).toBe("seedling");
      await page.keyboard.press("Enter");
      await expect.poll(() => editor.and(focused(page)).count()).toBe(1);
      expect(await editor.textContent()).toBe("Hello 🌱world");
      await trigger.press("Enter");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Escape");
      expect(await trigger.and(focused(page)).count()).toBe(1);
    });
  });

  it("takes keyboard focus for Emoji on a phone and leaves it in the editor on a tap", async () => {
    await inWrite(
      async (page) => {
        const editor = editorOf(page);
        await editor.click();
        await page.keyboard.insertText("Hello");
        const trigger = button(page, words.marks.emoji);
        const menu = page.getByRole("menu", { name: words.marks.emoji });
        const smile = menu.getByRole("menuitem", { name: "smile", exact: true });

        await trigger.tap();
        expect(await menu.isVisible()).toBe(true);
        expect(await menu.getByRole("menuitem").and(focused(page)).count()).toBe(0);
        await smile.tap();
        await expect.poll(() => editor.and(focused(page)).count()).toBe(1);
        expect(await editor.textContent()).toBe("Hello🙂");

        await openEmojiByKeyboard(page);
        expect(await smile.and(focused(page)).count()).toBe(1);
        await page.keyboard.press("Escape");
        expect(await trigger.and(focused(page)).count()).toBe(1);
      },
      { width: 390 },
    );
  });

  it("undoes and redoes two quick emoji choices independently of the rest of the letter", async () => {
    await inWrite(async (page) => {
      const editor = await writeAtEmojiCaret(page);
      const trigger = await openEmojiByKeyboard(page);
      await page.getByLabel("heart", { exact: true }).press("Enter");
      await trigger.press("Enter");
      await page.getByLabel("seedling", { exact: true }).press("Enter");
      await expect.poll(() => editor.and(focused(page)).count()).toBe(1);
      expect(await editor.textContent()).toBe("Hello ❤️🌱world");
      for (const [key, value] of [
        ["ControlOrMeta+z", "Hello ❤️world"],
        ["ControlOrMeta+z", "Hello world"],
        ["ControlOrMeta+Shift+z", "Hello ❤️world"],
        ["ControlOrMeta+Shift+z", "Hello ❤️🌱world"],
      ]) {
        await page.keyboard.press(key!);
        expect(await editor.textContent()).toBe(value);
      }
    });
  });

  it("reopens narrow composer More immediately after escaping by keyboard", async () => {
    await inWrite(
      async (page) => {
        await constrainActionsAtNarrowWidth(page);
        const toolbar = page.getByRole("toolbar", { name: words.verbs });
        const more = toolbar.getByRole("button", { name: "More", exact: true });
        await more.press("Enter", { timeout: 5000 });
        const menu = page.getByRole("menu", { name: "More", exact: true });
        expect(await menu.getByRole("menuitem", { name: words.later.verb }).and(focused(page)).count()).toBe(
          1,
        );
        await page.keyboard.press("ArrowDown");
        expect(
          await menu
            .getByRole("menuitem", { name: /Keyboard shortcuts/ })
            .and(focused(page))
            .count(),
        ).toBe(1);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Enter");
        expect(await menu.isVisible()).toBe(true);
        await page.setViewportSize({ width: 1440, height: 844 });
        await expect.poll(() => menu.count()).toBe(0);
        expect(
          await toolbar.getByRole("button", { name: words.send, exact: true }).and(focused(page)).count(),
        ).toBe(1);
      },
      { width: 930, draft: true, query: "&help&resize" },
    );
  });

  it.each([false, true])(
    "reopens held Drafts More by keyboard on a narrow screen (touch %s)",
    async (hasTouch) => {
      const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch });
      try {
        await openPlacesPage(
          page,
          `screen=drafts&state=held-reader&open=draft-nadja&device=${hasTouch ? "phone" : "desktop"}`,
        );
        const more = page
          .getByRole("toolbar", { name: "A send not confirmed" })
          .getByRole("button", { name: "More", exact: true });
        await more.press("Enter", { timeout: 5000 });
        const menu = page.getByRole("menu", { name: "More", exact: true });
        expect(await menu.getByRole("menuitem", { name: /It was sent/ }).count()).toBe(1);
        await page.keyboard.press("ArrowDown");
        expect(await menu.getByRole("menuitem").and(focused(page)).count()).toBe(1);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Enter");
        expect(await menu.isVisible()).toBe(true);
      } finally {
        await page.close();
      }
    },
  );

  it("moves Send later into and out of an already open More menu as Write resizes", async () => {
    await inWrite(
      async (page) => {
        await constrainActionsAtNarrowWidth(page);
        const toolbar = page.getByRole("toolbar", { name: words.verbs });
        const later = toolbar.getByRole("button", { name: words.later.verb });
        expect(await later.isVisible()).toBe(true);
        await toolbar.getByRole("button", { name: "More", exact: true }).click({ timeout: 5000 });
        const menu = page.getByRole("menu", { name: "More", exact: true });
        const overflowLater = menu.getByRole("menuitem", { name: words.later.verb });
        expect(await overflowLater.count()).toBe(0);
        await page.setViewportSize({ width: 930, height: 620 });
        await expect.poll(() => later.isVisible()).toBe(false);
        await expect.poll(() => overflowLater.isVisible()).toBe(true);
        await overflowLater.click({ trial: true });
        await overflowLater.focus();
        await page.setViewportSize({ width: 1440, height: 844 });
        await expect.poll(() => later.isVisible()).toBe(true);
        await expect.poll(() => overflowLater.count()).toBe(0);
        expect(await menu.getByRole("menuitem").and(focused(page)).count()).toBe(1);
      },
      { draft: true, query: "&detach&resize&help" },
    );
  });
});

const address = "studio@example.invalid";
const other = "workshop@example.invalid";
const mailboxName = "Neighbourhood Workshops and Studio Programmes";

async function draft(width: number, test: (page: Page) => Promise<void>, mailbox?: string) {
  const phone = width === 390;
  const page = await browser!.newPage({ viewport: { width, height: 900 }, hasTouch: phone });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    const query = new URLSearchParams({ device: phone ? "phone" : "desktop", "save-draft": "" });
    if (mailbox) query.set("mailbox-name", mailbox);
    await page.goto(`${ORIGIN}/?${query}`);
    await ready(page);
    await test(page);
  } finally {
    await page.close();
  }
}

async function ready(page: Page) {
  await page.locator('html[data-ready="1"]').waitFor();
}

const field = (page: Page, row: string) => page.getByRole("group", { name: row, exact: true });
const chip = (page: Page, row: string, name = address) =>
  field(page, row).getByRole("button", { name, exact: true });
const input = (page: Page, row: string) => field(page, row).getByRole("combobox");
const more = (page: Page) => page.getByRole("button", { name: "Cc Bcc", exact: true });
const focused = (control: Locator) => control.evaluate((el) => el === document.activeElement);

async function commit(page: Page, row: string, value: string) {
  const entry = input(page, row);
  await entry.fill(value);
  await entry.press("Enter");
}

async function paste(entry: Locator, value: string) {
  await entry.evaluate((el, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  }, value);
}

it("fits the named sender and Draft at desktop widths after reopening", async () => {
  for (const width of [1440, 930, 977, 1003]) {
    await draft(
      width,
      async (page) => {
        const subject = page.getByRole("textbox", { name: "Subject" });
        await subject.fill("Workshop plans");
        await page.locator(".tiptap").fill("Please bring the plans.");
        for (const reopened of [false, true]) {
          if (reopened) {
            await page.reload();
            await ready(page);
            expect(await subject.inputValue()).toBe("Workshop plans");
          }
          const row = page.locator('[data-line="from"]');
          const tag = row.getByText(mailboxName, { exact: true });
          const stamp = row.getByText("Draft", { exact: true });
          const boxes = await Promise.all([tag.boundingBox(), stamp.boundingBox(), row.boundingBox()]);
          const [name, status, from] = boxes.map((box) => box!);
          const context = `${width} px, ${reopened ? "reopened" : "before reopening"}`;
          expect.soft(await tag.evaluate((el) => el.scrollWidth <= el.clientWidth), context).toBe(true);
          expect.soft(status.x + status.width, context).toBeLessThanOrEqual(from.x + from.width + 1);
          if (width === 1440) {
            expect.soft(status.x, context).toBeGreaterThanOrEqual(name.x + name.width);
            expect.soft(Math.abs(status.y - name.y), context).toBeLessThan(name.height);
          } else {
            expect.soft(status.y, context).toBeGreaterThanOrEqual(name.y + name.height);
          }
        }
      },
      mailboxName,
    );
  }
}, 45_000);

it.each([1440, 390])(
  "keeps one chip per recipient after typing, pasting and reopening at %i px",
  async (width) => {
    await draft(width, async (page) => {
      await more(page).click();
      await commit(page, "To", address);
      await commit(page, "To", address);
      expect(await chip(page, "To").count()).toBe(1);
      const to = input(page, "To");
      await to.focus();
      await paste(to, `Studio <${address.toUpperCase()}>; ${address}`);
      expect(
        await field(page, "To")
          .getByRole("button", { name: /remove/i })
          .count(),
      ).toBe(1);
      await commit(page, "Bcc", other);
      await commit(page, "Bcc", other);
      const bcc = input(page, "Bcc");
      await bcc.focus();
      await paste(bcc, `${other}, ${other.toUpperCase()}, still typing`);
      expect(await bcc.inputValue()).toBe("still typing");
      expect(await chip(page, "Bcc", other).count()).toBe(1);
      expect(
        await field(page, "Bcc").getByRole("button", { name: other.toUpperCase(), exact: true }).count(),
      ).toBe(0);
      // Reopen a draft saved with duplicate chips by an earlier version.
      await page.evaluate(
        ({ address, other }) => {
          const saved = JSON.parse(sessionStorage.getItem("test-draft")!) as ComposeFields;
          saved.to = `${address.toUpperCase()}, ${saved.to}`;
          saved.bcc = `${other}, ${saved.bcc}`;
          sessionStorage.setItem("test-draft", JSON.stringify(saved));
        },
        { address, other },
      );
      await page.reload();
      await ready(page);
      expect(await chip(page, "To", address.toUpperCase()).count()).toBe(1);
      expect(await chip(page, "To").count()).toBe(0);
      expect(await chip(page, "Bcc", other).count()).toBe(1);
      expect(await bcc.inputValue()).toBe("still typing");
    });
  },
  30_000,
);

it.each([1440, 390])(
  "warns about a visible blind-copy recipient and moves them to Bcc at %i px",
  async (width) => {
    await draft(width, async (page) => {
      await more(page).click();
      await commit(page, "To", other);
      await commit(page, "Cc", address);
      await commit(page, "Bcc", address.toUpperCase());
      expect(await page.getByRole("status").filter({ hasText: "still visible in To or Cc" }).count()).toBe(1);
      await page.getByRole("button", { name: "Move to Bcc only." }).press("Enter");
      expect(await chip(page, "Cc").count()).toBe(0);
      expect(await input(page, "Bcc").evaluate((el) => el === document.activeElement)).toBe(true);
      await page.getByRole("textbox", { name: "Subject" }).fill("Workshop plans");
      await page.locator(".tiptap").fill("Please bring the plans.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.waitForFunction(() => sessionStorage.getItem("test-send") !== null);
      const sent = await page.evaluate(
        () => JSON.parse(sessionStorage.getItem("test-send") ?? "null") as MailSend,
      );
      expect(sent.cc?.length ?? 0).toBe(0);
      expect(sent.to?.some(({ address }) => address === other)).toBe(true);
      expect(sent.to?.some((p) => p.address.toLowerCase() === address)).toBe(false);
      expect(sent.bcc?.some((p) => p.address.toLowerCase() === address)).toBe(true);
    });
  },
  30_000,
);

it.each([1440, 390])(
  "can send after moving the only To recipient to Bcc at %i px",
  async (width) => {
    await draft(width, async (page) => {
      await more(page).click();
      await commit(page, "To", address);
      await commit(page, "Bcc", address.toUpperCase());
      await page.getByRole("textbox", { name: "Subject" }).fill("Workshop plans");
      await page.locator(".tiptap").fill("Please bring the plans.");
      const send = page.getByRole("button", { name: "Send", exact: true });
      expect(await send.isEnabled()).toBe(true);

      await page.getByRole("button", { name: "Move to Bcc only." }).press("Enter");
      expect(await chip(page, "To").count()).toBe(0);
      expect(await focused(input(page, "Bcc"))).toBe(true);
      expect(await send.isEnabled()).toBe(true);
      await input(page, "To").fill("unfinished");
      expect(await send.isEnabled()).toBe(false);
      await input(page, "To").fill("");
      expect(await send.isEnabled()).toBe(true);
      await send.click();
      await page.waitForFunction(() => sessionStorage.getItem("test-send") !== null);
      const sent = await page.evaluate(
        () => JSON.parse(sessionStorage.getItem("test-send") ?? "null") as MailSend,
      );
      expect(sent.to).toEqual([]);
      expect(sent.cc).toEqual([]);
      expect(sent.bcc?.some((p) => p.address.toLowerCase() === address)).toBe(true);
    });
  },
  30_000,
);

it.each([1440, 390])(
  "keeps the moved chip focused through two Alt+Down presses at %i px",
  async (width) => {
    await draft(width, async (page) => {
      await more(page).click();
      await commit(page, "To", address);
      await chip(page, "To").press("Alt+ArrowDown");
      expect(await focused(chip(page, "Cc"))).toBe(true);
      await page.keyboard.press("Alt+ArrowDown");
      expect(await focused(chip(page, "Bcc"))).toBe(true);
      await page.keyboard.press("Delete");
      expect(await chip(page, "Bcc").count()).toBe(0);
      expect(await focused(input(page, "Bcc"))).toBe(true);

      // The same address may already have a visible role in the destination.
      await commit(page, "To", address.toUpperCase());
      await commit(page, "Cc", address);
      await commit(page, "Cc", other);
      await chip(page, "To", address.toUpperCase()).press("Alt+ArrowDown");
      expect(await focused(chip(page, "Cc"))).toBe(true);
      expect(await chip(page, "Cc", address.toUpperCase()).count()).toBe(0);
      expect(await chip(page, "Cc", other).count()).toBe(1);
    });
  },
  30_000,
);

it("continues from Cc after opening the copy rows with Enter on a phone", async () => {
  await draft(390, async (page) => {
    await commit(page, "To", address);
    await input(page, "To").press("Tab");
    expect(await focused(page.getByRole("textbox", { name: "Subject" }))).toBe(true);
    await page.keyboard.press("Shift+Tab");
    expect(await focused(more(page))).toBe(true);
    await page.keyboard.press("Enter");
    expect(await focused(input(page, "Cc"))).toBe(true);
    await page.keyboard.press("Tab");
    expect(await focused(input(page, "Bcc"))).toBe(true);
  });
}, 30_000);

it("hits both edges of the From selector on a phone", async () => {
  const page = await browser!.newPage({ hasTouch: true });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    for (const [width, height] of [
      [390, 844],
      [390, 420],
      [844, 390],
      [344, 882],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`${ORIGIN}/?state=draft&device=phone`);
      await ready(page);
      const from = page.locator('[data-line="from"] .oh-slot');
      const size = await from.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = (y: number) => el.contains(document.elementFromPoint(r.x + r.width / 2, y));
        return {
          height: r.height,
          edges: hit(r.top + 2) && hit(r.bottom - 2),
          clear: !hit(r.bottom + 3) && !hit(r.top - 3),
        };
      });
      expect.soft(size.height).toBeGreaterThanOrEqual(40);
      expect(size.edges && size.clear).toBe(true);
    }
  } finally {
    await page.close();
  }
}, 30000);
