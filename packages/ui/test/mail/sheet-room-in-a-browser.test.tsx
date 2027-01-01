/**
 * THE ROOM AT A CONVERSATION'S END FOLLOWS THE REPLY. With a reply in the dock the last letter stands clear of it by a
 * step and the sheet's corner; without one the room is the action panel's. It follows at once, in Chromium and in
 * WebKit, as the reply opens and leaves, and with a phone's keyboard. The letters themselves never hear of it: handed
 * down to them, the opening of a reply would work out the style of the whole conversation again.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch } from "../../../../test/compare/render.mjs";
import { Sheet } from "../../src/mail/index.js";
import { DEVICES, entryCss, type Device } from "../compare/harness.js";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const engines = require_("@playwright/test") as typeof import("@playwright/test");

describe.each(["chromium", "webkit"] as const)("%s", (engine) => {
  let browser: Awaited<ReturnType<typeof launch>> | null = null;
  beforeAll(async () => {
    /* The shared launch carries Chromium's own switches. */
    browser = await (engine === "chromium" ? launch(engines.chromium) : engines.webkit.launch());
  }, 120_000);
  afterAll(async () => browser?.close());

  async function conversation(device: Device, actions: boolean) {
    const root = { "data-face": "paper", "data-scheme": "light", ...DEVICES[device].root };
    const attrs = Object.entries(root)
      .map(([k, v]) => ` ${k}="${v}"`)
      .join("");
    const [width, height] = DEVICES[device].window;
    const page = await browser!.newPage({ viewport: { width, height } });
    await page.setContent(`<!doctype html><html lang="en" class="oh-root"${attrs}><head><meta charset="utf-8">
<style>${await entryCss("mail")}</style><style>html,body{margin:0}#c{display:flex;height:100vh}</style></head>
<body><div id="c"${actions ? " data-reader-actions" : ""}>${renderToStaticMarkup(
      <Sheet
        kind="reading"
        gutter={null}
        dock={<div id="slot" />}
        foot={<button type="button">Reply</button>}
      >
        <article id="letter" style={{ height: 1200 }}>
          One letter
        </article>
      </Sheet>,
    )}</div></body></html>`);
    /** The room now, a frame after the last change; `of` what a length of the kit's tokens is in pixels. */
    const room = () =>
      page.evaluate(async () => {
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const letter = document.getElementById("letter")!;
        return {
          end: getComputedStyle(letter.closest(".oh-sheet-scroll")!).paddingBlockEnd,
          told: getComputedStyle(letter).getPropertyValue("--oh-sheet-foot-room"),
        };
      });
    const of = (length: string) =>
      page.evaluate((value) => {
        const probe = document.querySelector(".oh-sheet")!.appendChild(document.createElement("i"));
        probe.style.paddingBlockEnd = value;
        const px = getComputedStyle(probe).paddingBlockEnd;
        probe.remove();
        return px;
      }, length);
    const reply = (open: boolean) =>
      page.evaluate((opens) => {
        const slot = document.getElementById("slot")!;
        slot.innerHTML = opens ? '<section class="oh-composer" data-docked="">Reply</section>' : "";
        return parseFloat(getComputedStyle(slot.parentElement!).marginTop);
      }, open);
    return { page, room, of, reply };
  }

  it("follows the reply in the dock as it opens and leaves", async () => {
    const c = await conversation("desktop", false);
    const before = await c.room();
    expect(parseFloat(before.end), "the action panel's room").toBeGreaterThan(80);
    expect(await c.reply(true), "the conversation runs on under the dock's top edge").toBe(
      -parseFloat(await c.of("var(--r-sheet)")),
    );
    const open = await c.room();
    expect(open.end, "a step and the sheet's corner").toBe(await c.of("calc(var(--s5) + var(--r-sheet))"));
    await c.reply(false);
    expect((await c.room()).end, "the panel's room again").toBe(before.end);
    expect([before.told, open.told], "no letter is told").toEqual(["", ""]);
    await c.page.close();
  });

  it("keeps a phone's row of actions clear, and gives the room to the keyboard", async () => {
    const c = await conversation("phone", true);
    const own = await c.of("var(--s2)");
    expect((await c.room()).end).toBe(own);
    await c.reply(true);
    expect((await c.room()).end, "with a reply open").toBe(own);
    const keyboard = (up: boolean) =>
      c.page.evaluate(
        (on) => void document.querySelector(".oh-sheet")!.toggleAttribute("data-writing-keyboard", on),
        up,
      );
    await keyboard(true);
    expect((await c.room()).end, "with the keyboard up").toBe(await c.of("var(--ringw)"));
    await keyboard(false);
    expect((await c.room()).end, "with the keyboard away").toBe(own);
    await c.page.close();
  });
});
