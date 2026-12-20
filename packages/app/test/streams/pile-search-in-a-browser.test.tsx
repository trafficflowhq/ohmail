/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { Row } from "@ohmail/ui/mail";
import { afterEach, expect, it, vi } from "vitest";
import { prepareWriting } from "../../src/write/rich-entry.js";
import { listSeat } from "../places/list-seat.js";
import { chromium, pageOf } from "../support/browser-page.js";
import { fakeWindow } from "../support/fake-window.js";
import { letter, mountPiles, pilesOf } from "./world.js";

afterEach(cleanup);

it("gives the pile search its own line even with the longer German pile names", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const width of [390, 1024, 1280]) {
      const phone = width === 390;
      mountPiles({
        piles: pilesOf({}),
        letters: [],
        lang: "de",
        at: "#/resurface",
        window: fakeWindow(phone ? "phone" : "desktop"),
      });
      const head = document.querySelector("header.oh-listhead")!;
      await page.setViewportSize({ width, height: 800 });
      await page.setContent(
        pageOf({
          root: `data-device="${phone ? "phone" : "desktop"}" data-touch="${phone ? 1 : 0}"`,
          html: `<div style="width:${phone ? width : 400}px">${head.outerHTML}</div>`,
        }),
      );
      expect(await page.locator(".oh-seg").count()).toBe(0);
      const title = await page.getByRole("heading", { name: "Wieder auftauchen" }).boundingBox();
      const field = await page.getByRole("textbox").boundingBox();
      expect(field!.y).toBeGreaterThanOrEqual(title!.y + title!.height);
      expect(field!.width).toBeGreaterThan(250);
      cleanup();
    }
  } finally {
    await browser.close();
  }
});

it("keeps Done clear of the sender actions when hovering a Resurface row", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const row = renderToStaticMarkup(
      <Row
        who="Studio"
        people={[]}
        subject="Renewal"
        when="Friday"
        own={{ label: "Erledigt", icon: "check", onPress() {} }}
        places={[{ id: "news", label: "News", icon: "news", onPress() {} }]}
      />,
    );
    for (const width of [380, 539, 540, 720]) {
      await page.setContent(
        pageOf({
          root: 'data-device="desktop" data-touch="0"',
          html: `<div style="width:${width}px">${row}</div>`,
        }),
      );
      await page.locator(".oh-row").hover();
      const done = await page.getByRole("button", { name: "Erledigt" }).boundingBox();
      expect(done!.width).toBeGreaterThan(0);
      expect(done!.x + done!.width).toBeLessThanOrEqual(width);
      // Narrow lists leave the destinations to the row menu.
      if (width < 540) {
        expect(await page.locator("[data-place-verb]").isVisible()).toBe(false);
        continue;
      }
      const move = await page.getByRole("button", { name: "News" }).boundingBox();
      expect(move!.width).toBeGreaterThan(0);
      expect(move!.x + move!.width).toBeLessThanOrEqual(done!.x);
    }
  } finally {
    await browser.close();
  }
});

it("keeps Skip and Exit visible while answering on a phone", async () => {
  const date = new Date(Date.UTC(2026, 10, 14, 9)).toISOString();
  const message = letter("later", {
    subject: "Studio",
    date,
    triage: { messageId: "later", state: "reply_later", setAt: date, updatedAt: date, bubbleUpAt: null },
  });
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
  await prepareWriting();
  const browser = await chromium.launch();
  const height = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  try {
    listSeat({ first: "#/later", letters: [message], room: "phone" });
    fireEvent.click(await screen.findByRole("button", { name: "Reply Run" }));
    await screen.findByRole("textbox", { name: "Reply body" });
    const run = screen.getByRole("dialog", { name: "Reply run" });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.setContent(pageOf({ root: 'data-device="phone" data-touch="1"', html: run.outerHTML }));
    for (const name of ["Skip", "Exit"]) {
      expect(await page.getByRole("button", { name }).isVisible()).toBe(true);
    }
  } finally {
    height.mockRestore();
    await browser.close();
  }
});
