/**
 * A LINK IN A MESSAGE FRAME, IN A REAL ENGINE. First, a listener the parent puts on the frame's
 * document runs in Chromium and never in WebKit (the desktop window on macOS and Linux), with an
 * `allow-scripts` twin as the control that WebKit's listener is observable at all. Then, with the
 * shipped wiring (no frame listener) every admitted click is exactly ONE new-window request carrying the
 * href, in both engines — the request the desktop shell's `popup_route` answers — and neither the
 * app nor the frame moves. Control: a parent-document `_blank` anchor is one request, so a zero
 * reads as a zero.
 */
import { expect, test } from "@playwright/test";
import { LINKS, ORIGIN, frameLink, markerCount, openHarness, settle } from "./rig";

/** A content id or a dial string must stay inert even when the frame receives a click. */
function expectedLink(href: string) {
  const inert = /^(?:cid|tel):/.test(href);
  return { raw: inert ? "" : href, windows: inert ? [] : [href], inert };
}

const BLOCKED = "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set.";

test.describe("a parent-installed listener on the frame's document", () => {
  for (const link of LINKS) {
    const expected = expectedLink(link.href);
    test(`runs in chromium only — ${link.href.split(":")[0]} (${link.text})`, async ({ context, browserName }) => {
      const rig = await openHarness(context, browserName, "mode=listener");
      await frameLink(rig, link.text).click();
      await settle(rig.page);
      const seen = await rig.page.evaluate(() => window.__links);
      if (browserName === "webkit") {
        expect(seen.raw, "WebKit ran a listener in a frame sandboxed without scripts").toEqual([]);
        expect(seen.invoked).toEqual([]);
        expect(rig.console).toContain(BLOCKED);
        // A live anchor uses the native new-window action. Inert text has no such action.
        expect(rig.windows).toEqual(expected.windows);
      } else {
        expect(seen.raw).toEqual([expected.raw]);
        expect(seen.invoked).toEqual(link.href.startsWith("https:") ? [link.href] : []);
        // The listener cancelled it: the request the shell's door would answer never exists.
        expect(rig.windows).toEqual([]);
      }
      expect(rig.page.url()).toBe(`${ORIGIN}/harness.html?mode=listener`);
      expect(await markerCount(rig)).toBe(1);
    });

    test(`the control: with allow-scripts the listener runs in both — ${link.href.split(":")[0]} (${link.text})`, async ({ context, browserName }) => {
      const rig = await openHarness(context, browserName, "mode=listener&scripts=1");
      await frameLink(rig, link.text).click();
      await settle(rig.page);
      const seen = await rig.page.evaluate(() => window.__links);
      expect(seen.sandbox).toContain("allow-scripts");
      expect(seen.raw, `${browserName}'s listener was not observable even with scripts allowed`).toEqual([expected.raw]);
    });
  }
});

test.describe("the shipped wiring", () => {
  for (const link of LINKS) {
    const expected = expectedLink(link.href);
    test(`new-window request matches the admitted destination — ${link.href.split(":")[0]} (${link.text})`, async ({ context, browserName }) => {
      const rig = await openHarness(context, browserName, "mode=product");
      const anchor = frameLink(rig, link.text);
      if (expected.inert) {
        await expect(anchor).toHaveAttribute("data-ohmail-inert", "1");
        expect(await anchor.getAttribute("href")).toBeNull();
      } else {
        await expect(anchor).toHaveAttribute("href", link.href);
        await expect(anchor).toHaveAttribute("target", "_blank");
      }
      await anchor.click();
      await settle(rig.page);
      expect(rig.windows, `${browserName} opened the wrong destination`).toEqual(expected.windows);
      const seen = await rig.page.evaluate(() => window.__links);
      expect(seen.raw).toEqual([]);
      expect(rig.page.url()).toBe(`${ORIGIN}/harness.html?mode=product`);
      expect(await markerCount(rig), "the click navigated the frame").toBe(1);
    });
  }

  test("the control: a parent-document _blank anchor is one request", async ({ context, browserName }) => {
    const rig = await openHarness(context, browserName, "mode=product");
    await rig.page.locator("#parent-control").click();
    await settle(rig.page);
    expect(rig.windows).toEqual(["https://control.test/parent"]);
  });
});
