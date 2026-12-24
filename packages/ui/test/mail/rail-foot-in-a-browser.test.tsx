import { createRequire } from "node:module";
import { resolve } from "node:path";
import { build } from "esbuild";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch } from "../../../../test/compare/render.mjs";
import { ActivityLine } from "../../src/base/Feedback/ActivityLine.js";
import { Rail, RailEntry, RailFoot } from "../../src/mail/index.js";
import { SyncTrigger } from "../../src/mail/Shell/SyncTrigger.js";
import { entryCss, fontsCss } from "../compare/harness.js";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof launch>>;
beforeAll(async () => {
  browser = await launch(chromium);
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

const name = "A very long account name that must be shortened";
const address = "a.very.long.account.name.for.layout.testing@sample.invalid";

describe("the rail account and its tools", () => {
  for (const width of [1400, 1024]) {
    it(`keeps text and controls apart at ${width} and on hover`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        const foot = renderToStaticMarkup(
          <RailFoot
            account={{ name, address, note: address, title: "Mailboxes" }}
            tools={[
              { icon: "command", label: "Command palette · Ctrl K", keyHint: "Ctrl K" },
              { icon: "moon", label: "Dark" },
            ]}
          />,
        );
        await page.setContent(
          `<!doctype html><html data-face="paper" data-scheme="light" data-device="desktop" data-touch="0"><head><style>${await fontsCss()}</style><style>${await entryCss("mail")}</style></head><body><div class="oh-root"><div style="width:232px">${foot}</div></div></body></html>`,
        );
        await page.evaluate(() => document.fonts.ready);
        const account = page.getByRole("button", { name: `${name} · ${address}`, exact: true });
        const palette = page.getByRole("button", { name: "Command palette · Ctrl K" });
        const dark = page.getByRole("button", { name: "Dark" });
        const text = account.locator("span").filter({ hasText: name }).first();
        const measure = async () => ({
          text: await text.boundingBox(),
          palette: await palette.boundingBox(),
          dark: await dark.boundingBox(),
        });
        const before = await measure();
        if (process.env.FOOTER_SCREENSHOT)
          await page.screenshot({ path: `${process.env.FOOTER_SCREENSHOT}-${width}.png` });
        await palette.hover();
        const hover = await measure();
        expect(await palette.innerText()).toBe("");
        expect(before.text!.x + before.text!.width).toBeLessThanOrEqual(before.palette!.x);
        expect(before.palette!.x + before.palette!.width).toBeLessThanOrEqual(before.dark!.x);
        expect(hover).toEqual(before);
        expect(await account.getAttribute("data-tip")).toBe("Mailboxes");
        expect(await text.getAttribute("title")).toBeNull();
        expect(
          await text.evaluate((el) =>
            Array.from(el.children).every((child) => getComputedStyle(child).textOverflow === "ellipsis"),
          ),
        ).toBe(true);
      } finally {
        await page.close();
      }
    });
  }
});

it("stands a tip above the buttons of the foot, which stand side by side, and beside a place of the rail", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
  try {
    const rail = renderToStaticMarkup(
      <Rail
        label="Places"
        groups={[
          <RailEntry key="news" kind="place" icon="news">
            News
          </RailEntry>,
        ]}
        foot={
          <RailFoot
            pull={{ label: "Pull new mail" }}
            account={{
              name: "Mila Brunner",
              address: "mila@brunner.example",
              note: "2 mailboxes",
              title: "Mailboxes",
            }}
            tools={[
              { icon: "command", label: "Command palette" },
              { icon: "moon", label: "Dark" },
            ]}
          />
        }
      />,
    );
    await page.setContent(
      `<!doctype html><html data-face="paper" data-scheme="light" data-device="desktop" data-touch="0"><head><style>${await entryCss("mail")}</style></head><body><div class="oh-root"><div style="width:232px">${rail}</div></div></body></html>`,
    );
    const side = (name: string) =>
      page
        .getByRole("button", { name })
        .first()
        .evaluate((el) => getComputedStyle(el).getPropertyValue("--oh-tip-side").trim());
    expect(await side("News")).toBe("right");
    for (const name of ["Mila Brunner", "Command palette", "Dark", "Pull new mail"])
      expect(await side(name), name).not.toBe("right");
  } finally {
    await page.close();
  }
});

/** The tip's own code, as a page loads it. */
const tipCode = async () =>
  (
    await build({
      entryPoints: [resolve(import.meta.dirname, "../../src/base/Overlays/tip.ts")],
      bundle: true,
      write: false,
      format: "iife",
      loader: { ".css": "empty" },
      logLevel: "silent",
    })
  ).outputFiles[0]!.text;

it("hides no other button of the rail's foot under a tip, each with the pointer on it", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 768 } });
  try {
    const rail = renderToStaticMarkup(
      <Rail
        label="Places"
        groups={["Trash", "Spam", "History"].map((place) => (
          <RailEntry key={place} kind="place" icon="news">
            {place}
          </RailEntry>
        ))}
        foot={
          <RailFoot
            pull={{ label: "Pull new mail" }}
            account={{
              name: "Mila Brunner",
              address: "mila@brunner.example",
              note: "2 mailboxes",
              title: "Mailboxes",
            }}
            tools={[
              { icon: "command", label: "Command palette", keyHint: "Ctrl K" },
              { icon: "moon", label: "Dark" },
              { icon: "settings", label: "Settings" },
            ]}
          />
        }
      />,
    );
    await page.setContent(
      `<!doctype html><html data-face="paper" data-scheme="light" data-device="desktop" data-touch="0"><head><style>${await fontsCss()}</style><style>${await entryCss("mail")}</style></head><body><div class="oh-root" style="position:absolute;bottom:0;left:0;width:216px">${rail}</div></body></html>`,
    );
    await page.addScriptTag({ content: await tipCode() });
    await page.evaluate(() => document.fonts.ready);
    let seen = 0;
    for (const button of await page.getByRole("button").all()) {
      await page.mouse.move(900, 100);
      await page.waitForTimeout(450);
      await button.hover();
      const tip = page.locator(".oh-tip[data-on]");
      await page.waitForTimeout(400);
      if ((await tip.count()) === 0) continue;
      seen += 1;
      const under = await page.evaluate(() => {
        const tip = document.querySelector(".oh-tip[data-on]")!.getBoundingClientRect();
        return [...document.querySelectorAll("button")]
          .filter((b) => {
            const r = b.getBoundingClientRect();
            return (
              r.width > 0 &&
              r.left < tip.right &&
              r.right > tip.left &&
              r.top < tip.bottom &&
              r.bottom > tip.top
            );
          })
          .map((b) => b.getAttribute("aria-label") ?? b.textContent);
      });
      expect(under, `${await button.getAttribute("aria-label")}: ${await tip.innerText()}`).toEqual([]);
    }
    expect(seen).toBeGreaterThanOrEqual(3);
  } finally {
    await page.close();
  }
}, 60_000);

it("keeps a tip narrower than the window at a large text size", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.setContent(
      `<!doctype html><html style="zoom:1.5;--ui-zoom:1.5" data-face="paper"><head><style>${await entryCss("mail")}</style></head><body><div class="oh-root"><div class="oh-tip" data-on><span class="oh-tip-words">${"An available action with a long name ".repeat(4)}</span></div></div></body></html>`,
    );
    const tip = await page.locator(".oh-tip").evaluate((el) => ({
      most: Number.parseFloat(getComputedStyle(el).maxWidth),
      drawn: el.getBoundingClientRect().width,
    }));
    expect(tip.most).toBe(236);
    expect(tip.drawn).toBeLessThanOrEqual(390);
  } finally {
    await page.close();
  }
});

it("keeps the German count and progress bar beside the download icon while Pull stays available", async () => {
  const page = await browser.newPage();
  try {
    const button = renderToStaticMarkup(
      <SyncTrigger
        trigger={{ current: null }}
        phone={false}
        action={{ label: "Neue Mails abrufen", shortcut: "p", run: () => {} }}
        label="Mails werden geladen"
        title="Synchronisierung"
        loading
        busy={false}
        syncing
        percent={60}
        counter="60 von 100"
        open={false}
        toggle={() => {}}
      />,
    );
    await page.setContent(
      `<!doctype html><html lang="de" data-face="paper" data-scheme="light" data-device="desktop" data-touch="0"><head><style>${await fontsCss()}</style><style>${await entryCss("mail")}</style></head><body><div class="oh-root"><div style="width:232px">${button}</div></div></body></html>`,
    );
    await page.evaluate(() => document.fonts.ready);
    const pull = page.getByRole("button", { name: "Neue Mails abrufen", exact: true });
    const details = page.getByRole("button", { name: "Synchronisierung", exact: true });
    expect(await pull.getAttribute("aria-keyshortcuts")).toBe("p");
    expect(await pull.getAttribute("aria-haspopup")).toBeNull();
    expect(await details.getAttribute("aria-haspopup")).toBe("dialog");
    expect(await pull.getAttribute("data-tip")).toContain("Mails werden geladen");
    expect(await pull.getAttribute("data-tip")).toContain("60%");
    const label = await pull.locator(".oh-railentry-sign").boundingBox();
    const number = await page.getByText("60 von 100", { exact: true }).boundingBox();
    const bar = await page.locator(".oh-sync-meter").boundingBox();
    expect(label!.x + label!.width).toBeLessThan(bar!.x);
    expect(bar!.x + bar!.width).toBeLessThan(number!.x);
    for (const part of [label!, number!])
      expect(Math.abs(part.y + part.height / 2 - bar!.y - bar!.height / 2)).toBeLessThan(1);
    const fill = pull.locator(".oh-sync-fill");
    expect.soft(await fill.evaluate((el) => el.style.transform)).toBe("scaleX(0.6)");
    expect.soft(await fill.evaluate((el) => getComputedStyle(el).transitionProperty)).toBe("transform");
    expect
      .soft(
        await pull.evaluate((el) => {
          const description = el.getAttribute("aria-describedby");
          return description && document.getElementById(description)?.textContent;
        }),
      )
      .toBe("Mails werden geladen · 60 von 100 · 60%");
    for (const dir of ["ltr", "rtl"]) {
      await page.evaluate((value) => (document.documentElement.dir = value), dir);
      const edge = await fill.evaluate((el) => {
        const track = el.parentElement!.getBoundingClientRect();
        const ink = el.getBoundingClientRect();
        return { start: ink.left - track.left, end: track.right - ink.right, ratio: ink.width / track.width };
      });
      expect.soft(dir === "ltr" ? edge.start : edge.end).toBeCloseTo(0, 2);
      expect.soft(edge.ratio).toBeCloseTo(0.6, 3);
    }
    expect(await page.locator(".oh-railentry-name").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  } finally {
    await page.close();
  }
});

it("leaves a centered, static line a third as wide when reduced motion is requested", async () => {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  try {
    await page.setContent(
      `<style>${await entryCss("base")}</style><div role="status" style="width: 300px">${renderToStaticMarkup(<ActivityLine />)}</div>`,
    );
    const line = await page.getByRole("status").evaluate((status) => {
      const mark = status.firstElementChild!;
      const style = getComputedStyle(mark, "::before");
      return {
        hidden: mark.getAttribute("aria-hidden"),
        width: style.width,
        height: style.height,
        offset: new DOMMatrix(style.transform).m41,
        animations: mark.getAnimations({ subtree: true }).length,
      };
    });
    expect(line).toEqual({ hidden: "true", width: "100px", height: "2px", offset: 100, animations: 0 });
  } finally {
    await page.close();
  }
}, 30_000);

it("keeps the whole keyboard focus ring around Write inside the rail", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const rail = renderToStaticMarkup(<Rail label="Places" write={{ label: "Write" }} groups={[]} />);
    await page.setContent(
      `<!doctype html><html data-face="paper" data-scheme="light" data-device="desktop"><head><style>${await entryCss("mail")}</style></head><body><div class="oh-root">${rail}</div></body></html>`,
    );
    const write = page.getByRole("button", { name: "Write", exact: true });
    await write.focus();
    const ring = await write.evaluate((button) => {
      const style = getComputedStyle(button);
      const width = parseFloat(style.outlineWidth);
      const reach = width + parseFloat(style.outlineOffset);
      const rect = button.getBoundingClientRect();
      const rail = button.closest("nav")!.getBoundingClientRect();
      return { width, clearance: Math.min(rect.top - rail.top, rect.left - rail.left) - reach };
    });
    expect(ring.width).toBeGreaterThan(0);
    expect(ring.clearance).toBeGreaterThanOrEqual(0);
  } finally {
    await page.close();
  }
});
