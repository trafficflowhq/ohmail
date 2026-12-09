/**
 * THE FIRST RUN'S PAGE IN MONO STANDS IN THE MIDDLE OF THE WINDOW. Mono draws a page as a window of its own
 * measure (the kit's Page sets 720 wide, 1120 with two columns); the stage that holds it puts it in the middle, as the
 * doors' stage does. The first run once drew it in the top left corner of the window, the rest of the window empty.
 * Laid out in Chromium under every sheet the product page loads and the first run's own.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Button, Page } from "@ohmail/ui/base";
import { WindowCounts } from "../../../src/mailboxes/first-run/Window.js";
import { sayOf } from "../../../src/mailboxes/first-run/words.js";
import { TextProvider, useTextLookup } from "../../../src/text/index.js";
import en from "../../../messages/mailboxes.en.json" with { type: "json" };
import de from "../../../messages/mailboxes.de.json" with { type: "json" };
import { Stage } from "../../../src/frame/Stage.js";
import { chromium, pageOf, REPO } from "../../support/browser-page.js";

type Browser = Awaited<ReturnType<typeof chromium.launch>>;
let browser: Browser | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

const OWN = ["packages/app/src/mailboxes/first-run/placement.css"];

async function placed(face: "paper" | "mono", columns: 1 | 2) {
  const html = renderToStaticMarkup(
    <div className="oh-root" style={{ position: "fixed", inset: 0 }}>
      <Stage open label="Setup">
        <div className="mbx-run" tabIndex={-1}>
          <Page
            columns={columns}
            line="Organize the last year"
            material={columns === 2 ? <p>The new folders</p> : undefined}
            acts={<Button>Agree and start organizing</Button>}
          >
            <p>Nothing moves until you agree.</p>
          </Page>
        </div>
      </Stage>
    </div>,
  );
  const root = `data-face="${face}" data-scheme="light" data-device="desktop" data-touch="0"`;
  const tab = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await tab.setContent(pageOf({ html, root }, "", OWN));
    return await tab.evaluate(() => {
      const r = document.querySelector(".oh-page")!.getBoundingClientRect();
      return {
        left: r.left,
        right: innerWidth - r.right,
        top: r.top,
        bottom: innerHeight - r.bottom,
        width: r.width,
      };
    });
  } finally {
    await tab.close();
  }
}

describe("the first run's page", () => {
  it.each([1, 2] as const)(
    "in Mono on a desktop, %i column(s), stands in the middle of the window",
    async (columns) => {
      const at = await placed("mono", columns);
      expect(at.width).toBe(columns === 2 ? 1120 : 720);
      expect(Math.abs(at.left - at.right)).toBeLessThanOrEqual(1);
      expect(Math.abs(at.top - at.bottom)).toBeLessThanOrEqual(1);
    },
    60_000,
  );

  it("in the oh face fills the window's width, as before", async () => {
    const at = await placed("paper", 2);
    expect([at.left, at.right, at.width]).toEqual([0, 0, 1440]);
  }, 60_000);
});

function Preview({ locale }: { locale: "en" | "de" }) {
  return (
    <WindowCounts
      bulkCount={false}
      exact
      count={{ letters: 6, senders: 4, total: 6, mirrored: true, complete: true }}
      history={0}
      number={new Intl.NumberFormat(locale)}
      say={sayOf(useTextLookup())}
    />
  );
}

describe("the history count and its follow-up sentence", () => {
  for (const locale of ["en", "de"] as const) {
    for (const face of ["paper", "mono"]) {
      it.each([390, 1440])(`have space between them in ${face}, ${locale}, at %i pixels`, async (width) => {
        const messages = locale === "en" ? en : de;
        const html = renderToStaticMarkup(
          <TextProvider locale={locale} messages={messages} timeZone="UTC">
            <div className="oh-root">
              <Preview locale={locale} />
            </div>
          </TextProvider>,
        );
        const root = `data-face="${face}" data-scheme="light" data-device="${width === 390 ? "phone" : "desktop"}"`;
        const tab = await browser!.newPage({ viewport: { width, height: 900 } });
        try {
          await tab.setContent(pageOf({ html, root }, "", OWN));
          const last = await tab
            .locator("dl")
            .filter({ hasText: messages.onboarding.countHistory })
            .boundingBox();
          const note = await tab
            .locator("p")
            .filter({ hasText: messages.onboarding.windowLater })
            .boundingBox();
          expect(note!.y).toBeGreaterThan(last!.y + last!.height);
        } finally {
          await tab.close();
        }
      });
    }
  }
});

let setupScript: string | undefined;

async function setupPage(width: number, held = false) {
  setupScript ??= execFileSync(
    join(REPO, "node_modules/.bin/esbuild"),
    [
      "packages/app/test/mailboxes/first-run/setup-in-a-browser.page.tsx",
      "--bundle",
      "--format=iife",
      "--jsx=automatic",
      "--conditions=ohmail-source",
      "--loader:.css=empty",
      "--loader:.svg=empty",
      '--define:process.env.NODE_ENV="production"',
      "--log-level=error",
    ],
    { cwd: REPO, encoding: "utf8", maxBuffer: 12 * 1024 * 1024 },
  );

  const isPhone = width === 390;
  const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch: isPhone });
  const html = held ? '<div id="app" data-held></div>' : '<div id="app"></div>';
  const root = `data-scheme="light" data-device="${isPhone ? "phone" : "desktop"}" data-touch="${isPhone ? 1 : 0}"`;
  await page.setContent(pageOf({ html, root }, "", OWN));
  await page.addScriptTag({ content: setupScript });
  return page;
}

it.each([390, 1440])(
  "shows the complete read-only explanation at %i pixels",
  async (width) => {
    const page = await setupPage(width, true);
    try {
      const value = page.locator(".oh-settingline-value").filter({ hasText: en.mailboxes.readerReadsOnly });
      const fits = await value.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const box = element.getBoundingClientRect();
        const lines = [...range.getClientRects()];
        return (
          lines.length > 1 &&
          lines.every((line) => line.right <= box.right + 1 && line.bottom <= box.bottom + 1)
        );
      });
      expect(fits).toBe(true);
    } finally {
      await page.close();
    }
  },
  30_000,
);

it("focuses the range choices when a hardware keyboard opens the menu on a touchscreen", async () => {
  const page = await setupPage(390);
  try {
    const trigger = page.locator('.oh-page-say button[aria-haspopup="menu"]');
    const activeIsTrigger = () => trigger.evaluate((node) => node === document.activeElement);
    const activeChoice = () => page.evaluate(() => document.activeElement?.getAttribute("role"));
    await trigger.press("Enter");
    await page.getByRole("menuitemradio").first().waitFor();
    expect(await activeChoice()).toBe("menuitemradio");
    await page.keyboard.press("Home");
    expect(
      await page
        .getByRole("menuitemradio")
        .first()
        .evaluate((node) => node === document.activeElement),
    ).toBe(true);
    await page.keyboard.press("ArrowDown");
    expect(
      await page
        .getByRole("menuitemradio")
        .nth(1)
        .evaluate((node) => node === document.activeElement),
    ).toBe(true);
    await page.keyboard.press("Enter");
    expect(await trigger.textContent()).toContain(en.onboarding.win180);
    await trigger.press("Enter");
    await page.keyboard.press("Escape");
    expect(await activeIsTrigger()).toBe(true);

    await trigger.tap();
    await page.getByRole("menuitemradio").first().waitFor();
    expect(await activeChoice()).not.toBe("menuitemradio");
    await page.getByRole("menuitemradio").first().tap();
    expect(await trigger.textContent()).toContain(en.onboarding.win90);
  } finally {
    await page.close();
  }
}, 30_000);
