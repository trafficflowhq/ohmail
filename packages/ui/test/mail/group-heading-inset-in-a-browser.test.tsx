/**
 * A LIST'S GROUP HEADINGS START WHERE ITS ROWS DO ("Resurfaced", "New", "Earlier", "Seen up to here"), in both looks,
 * on the desktop and the phone, whatever order an app's bundler hands the kit's sheets in: the web app's production
 * build can put the kit's base sheet after the heading's own.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch } from "../../../../test/compare/render.mjs";
import { GroupHeading } from "../../src/mail/index.js";
import { DEVICES, entryCss, fontsCss } from "../compare/harness.js";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof launch>>;
beforeAll(async () => {
  browser = await launch(chromium);
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

async function inset(
  face: "paper" | "ohmarchy",
  scheme: "light" | "dark",
  device: "desktop" | "phone",
  baseLast: boolean,
) {
  const [width, height] = DEVICES[device].window;
  const page = await browser.newPage({ viewport: { width, height } });
  try {
    const root = Object.entries({ "data-face": face, "data-scheme": scheme, ...DEVICES[device].root })
      .map(([k, v]) => ` ${k}="${v}"`)
      .join("");
    const parts = renderToStaticMarkup(
      <>
        <GroupHeading count="1" hot>
          Resurfaced
        </GroupHeading>
        <GroupHeading count="20:36">Seen up to here</GroupHeading>
      </>,
    );
    const late = baseLast ? `<style>${await entryCss("base")}</style>` : "";
    await page.setContent(
      `<!doctype html><html${root}><head><style>${await fontsCss()}</style><style>${await entryCss("mail")}</style>${late}<style>html,body{margin:0}</style></head><body><div class="oh-root"><div id="probe" style="padding-left:var(--flush)"></div>${parts}</div></body></html>`,
    );
    return await page.evaluate(() => {
      const probe = parseFloat(getComputedStyle(document.getElementById("probe")!).paddingLeft);
      return [...document.querySelectorAll<HTMLElement>(".oh-groupheading")].map((h) => {
        const style = getComputedStyle(h);
        return {
          flush: probe,
          start: parseFloat(style.paddingLeft),
          top: parseFloat(style.paddingTop),
          margin: style.marginTop,
        };
      });
    });
  } finally {
    await page.close();
  }
}

describe("a group heading's inset", () => {
  for (const face of ["paper", "ohmarchy"] as const)
    for (const device of ["desktop", "phone"] as const)
      for (const scheme of ["light", "dark"] as const)
        it(`${face} ${scheme} ${device}: the name starts at the rows' inner edge`, async () => {
          const first = await inset(face, scheme, device, false);
          const last = await inset(face, scheme, device, true);
          expect(first).toHaveLength(2);
          for (const h of first) {
            expect(h.start).toBeGreaterThanOrEqual(h.flush);
            expect(h.top).toBeGreaterThan(0);
            expect(h.margin).toBe("0px");
          }
          expect(last, "the kit's base sheet came last").toEqual(first);
        }, 60_000);
});
