/** @vitest-environment jsdom */
/** THE ONE ACTION AT A SETTINGS PAGE'S FOOT ON A PHONE: in the middle, the same rim at both ends, its shadow uncut. */
import { cleanup, render } from "@testing-library/react";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ActionPanel, SettingsHead, Sheet } from "@ohmail/ui/mail";
import { chromium, pageOf } from "../support/browser-page.js";

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

it("stands in the middle of the window, evenly in its capsule, and no box around it cuts its shadow", async () => {
  render(
    <div className="oh-root">
      <Sheet
        kind="reading"
        foot={
          <ActionPanel
            label="Invites"
            items={[
              { id: "make", label: "Make an invite link", icon: "plus", kind: "ink", onPress: () => {} },
            ]}
          />
        }
      >
        <SettingsHead title="Invites" />
      </Sheet>
    </div>,
  );
  const html = document.body.innerHTML;
  cleanup();
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.setContent(
      pageOf({ html, root: 'data-face="paper" data-scheme="light" data-device="phone" data-touch="1"' }),
    );
    const drawn = await page.evaluate(() => {
      const bar = document.querySelector(".oh-actionpanel-bar")!.getBoundingClientRect();
      const verb = document.querySelector(".oh-actionpanel-verb")!.getBoundingClientRect();
      const cuts = [];
      for (
        let el = document.querySelector(".oh-actionpanel");
        el && !el.matches(".oh-sheet");
        el = el.parentElement
      )
        if (getComputedStyle(el).overflowX !== "visible") cuts.push(el.className);
      return {
        off: Math.abs(Math.round((bar.left + bar.right) / 2 - innerWidth / 2)),
        rims: [Math.round(verb.left - bar.left), Math.round(bar.right - verb.right)],
        cuts,
      };
    });
    expect(drawn.off).toBe(0);
    expect(drawn.rims[0]).toBe(drawn.rims[1]);
    expect(drawn.cuts).toEqual([]);
  } finally {
    await page.close();
  }
});
