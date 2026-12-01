/**
 * THE FIRST RUN'S PAGE IN OHMARCHY STANDS IN THE MIDDLE OF THE WINDOW. Ohmarchy draws a page as a window of its own
 * measure (the kit's Page sets 720 wide, 1120 with two columns); the stage that holds it puts it in the middle, as the
 * doors' stage does. The first run once drew it in the top left corner of the window, the rest of the window empty.
 * Laid out in Chromium under every sheet the product page loads and the first run's own.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Button, Page } from "@ohmail/ui/base";
import { Stage } from "../../../src/frame/Stage.js";
import { chromium, pageOf } from "../../support/browser-page.js";

type Browser = Awaited<ReturnType<typeof chromium.launch>>;
let browser: Browser | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

const OWN = ["packages/app/src/mailboxes/first-run/placement.css"];

async function placed(face: "paper" | "ohmarchy", columns: 1 | 2) {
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
    "in Ohmarchy on a desktop, %i column(s), stands in the middle of the window",
    async (columns) => {
      const at = await placed("ohmarchy", columns);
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
