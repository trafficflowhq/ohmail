import { UNDO_MS } from "@ohmail/app-logic/press/undo-window";
import type { Browser, Locator, Page } from "@playwright/test";
import { expect, it } from "vitest";
import ohboxDe from "../../messages/ohbox.de.json";
import ohboxEn from "../../messages/ohbox.en.json";

export function phoneOverlayCases(fixtures: () => { browser: Browser; ohbox: string; streams: string }) {
  const origin = "https://mail.states.invalid";
  async function open(fixture: "ohbox" | "streams", query: string, phone = true) {
    const rig = fixtures();
    const context = await rig.browser.newContext({
      viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
      hasTouch: phone,
      isMobile: phone,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    await page.route(`${origin}/**`, (route) =>
      route.fulfill({ contentType: "text/html", body: rig[fixture] }),
    );
    await page.goto(`${origin}/?device=${phone ? "phone" : "desktop"}&open=none&${query}`);
    return page;
  }

  const selected = (page: Page, count: number) =>
    page.getByRole("button", { name: new RegExp(`${count} selected`) });
  const select = (page: Page) => page.getByRole("button", { name: "Select the message" });
  const selectionMore = (page: Page) =>
    page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "More", exact: true });
  const restore = (page: Page) => page.getByRole("button", { name: "Restore draft" });

  async function tapCentre(page: Page, target: Locator) {
    const box = (await target.boundingBox({ timeout: 2000 }))!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    expect(
      await target.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), { x, y }),
    ).toBe(true);
    await page.touchscreen.tap(x, y);
  }

  it("opens the ended sign-in notice beside draft recovery", async () => {
    const page = await open("ohbox", "recovery&stacked-notices");
    try {
      await restore(page).waitFor();
      await page.getByRole("button", { name: "1 more notice" }).tap();
      await tapCentre(page, page.getByRole("menuitem", { name: "An older copy of your sign-in ended." }));
      await page.getByRole("button", { name: "Details" }).tap({ timeout: 2000 });
      await page.getByText("An older browser session ended.", { exact: true }).waitFor({ timeout: 2000 });
      await page.getByRole("button", { name: "Close", exact: true }).tap();
      await restore(page).tap({ timeout: 2000 });
      expect(await page.locator("body").getAttribute("data-draft-restored")).toBe("yes");
    } finally {
      await page.context().close();
    }
  });

  it.each([
    { phone: false, lang: "en", words: ohboxEn.ohbox },
    { phone: true, lang: "en", words: ohboxEn.ohbox },
    { phone: false, lang: "de", words: ohboxDe.ohbox },
    { phone: true, lang: "de", words: ohboxDe.ohbox },
  ])(
    "shows the full Trash refusal and puts the row back in $lang (phone $phone)",
    async ({ phone, lang, words }) => {
      const page = await open("ohbox", `trash-refusal&lang=${lang}`, phone);
      try {
        await page.clock.install();
        const row = page.locator('.oh-row[data-listing][data-id="petra-talk"]');
        const pick = page
          .locator(".oh-row-slot")
          .filter({ has: row })
          .getByRole("button", { name: words.keyPick });
        await (phone ? pick.tap({ timeout: 2500 }) : pick.click({ timeout: 2500 }));
        const more = page
          .getByRole("toolbar", { name: words.bar.label })
          .getByRole("button", { name: words.actionMore, exact: true });
        await (phone ? more.tap() : more.click());
        const remove = page.getByRole("menuitem", { name: words.actionDelete, exact: true });
        await (phone ? remove.tap() : remove.click());
        await row.waitFor({ state: "detached", timeout: 1500 });
        await page.clock.fastForward(UNDO_MS);
        const status = page
          .locator(".fr-report [role=status]")
          .filter({ hasText: words.deleteNoTrash.slice(0, -1) });
        await status.waitFor({ timeout: 3500 });
        expect(await row.isVisible()).toBe(true);
        expect(
          await status.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(el.querySelector(".oh-report-said, .oh-report-why")!);
            const right = Math.max(...Array.from(range.getClientRects(), (rect) => rect.right));
            return right <= box.right;
          }),
          "the full refusal fits inside the report",
        ).toBe(true);
      } finally {
        await page.context().close();
      }
    },
  );

  it.each(["news", "receipts"])("a More scrim tap does not open the %s letter underneath", async (place) => {
    const page = await open("streams", `place=${place}&body=short`);
    try {
      const card = page.locator("[data-stream-item]").first();
      const box = (await card.boundingBox({ timeout: 3000 }))!;
      const x = 345;
      const y = box.y + box.height / 2;
      const frame = page.locator(".fr-frame[data-letter]");
      const more = page
        .getByRole("navigation", { name: "Places" })
        .getByRole("button", { name: "More", exact: true });
      const drawer = page.getByRole("dialog", { name: "More" });
      await more.tap();
      await drawer.waitFor();
      expect(
        await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.hasAttribute("data-scrim"), {
          x,
          y,
        }),
      ).toBe(true);
      await page.touchscreen.tap(x, y);
      await drawer.waitFor({ state: "hidden" });
      expect(await frame.count()).toBe(0);
      await card.getByRole("heading", { name: /^Issue / }).tap({ timeout: 2000 });
      await frame.waitFor({ timeout: 2000 });
    } finally {
      await page.context().close();
    }
  });

  it.each([false, true])("keeps two selected letters but closes Move on reload (phone %s)", async (phone) => {
    const page = await open("ohbox", "pick-selection", phone);
    try {
      const ids = ["hostwerk-renewal", "petra-talk"];
      for (const id of ids) {
        const row = page.locator(`.oh-row[data-listing][data-id="${id}"]`);
        const button = page
          .locator(".oh-row-slot")
          .filter({ has: row })
          .getByRole("button", { name: "Select the message" });
        await (phone ? button.tap({ timeout: 2500 }) : button.click({ timeout: 2500 }));
      }
      await selected(page, 2).waitFor({ timeout: 2000 });
      if (phone) {
        await selectionMore(page).tap();
        await page.getByRole("menuitem", { name: "Move", exact: true }).tap({ timeout: 2000 });
      } else {
        const move = page
          .getByRole("toolbar", { name: "Selection" })
          .getByRole("button", { name: "Move", exact: true });
        if (await move.isVisible()) await move.click();
        else {
          await selectionMore(page).click();
          await page.getByRole("menuitem", { name: "Move", exact: true }).click({ timeout: 2000 });
        }
      }
      const picker = page.getByRole("dialog", { name: "Move", exact: true });
      await picker.waitFor({ timeout: 2000 });
      await page.reload();
      await selected(page, 2).waitFor({ timeout: 2000 });
      expect(await picker.count()).toBe(0);
      for (const id of ids)
        expect(
          await page
            .locator(`.oh-row[data-listing][data-id="${id}"]`)
            .locator(".oh-row-open")
            .getAttribute("aria-pressed"),
        ).toBe("true");
      const fresh = await page.context().newPage();
      try {
        await fresh.route(`${origin}/**`, (route) =>
          route.fulfill({ contentType: "text/html", body: fixtures().ohbox }),
        );
        await fresh.goto(page.url());
        await select(fresh).first().waitFor({ timeout: 2000 });
        expect(await fresh.getByRole("toolbar", { name: "Selection" }).count()).toBe(0);
      } finally {
        await fresh.close();
      }
      await page.evaluate(() => window.history.replaceState(null, "", `${location.href}&omit-picked`));
      await page.reload();
      await selected(page, 1).waitFor({ timeout: 2000 });
      expect(
        await page
          .locator('.oh-row[data-listing][data-id="hostwerk-renewal"]')
          .locator(".oh-row-open")
          .getAttribute("aria-pressed"),
      ).toBe("true");
      expect(await page.locator('.oh-row[data-listing][data-id="petra-talk"]').count()).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  it("focuses selection More by keyboard on touch and returns focus on Escape", async () => {
    const page = await open("ohbox", "");
    try {
      await select(page).first().press("Enter");
      const more = selectionMore(page);
      await more.press("Enter");
      const menu = page.getByRole("menu", { name: "More" });
      await menu.waitFor({ timeout: 2000 });
      const focused = menu.locator("[role=menuitem]:focus");
      expect(await focused.count()).toBe(1);
      const first = await focused.textContent();
      await page.keyboard.press("ArrowDown");
      expect(await focused.textContent({ timeout: 1000 })).not.toBe(first);
      await page.keyboard.press("Escape");
      expect(await more.evaluate((el) => el === document.activeElement)).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  it("opens History from the bottom of Ohbox while Restore draft is visible", async () => {
    const page = await open("ohbox", "recovery&recovery-detail&many=30&older-history");
    try {
      await restore(page).waitFor();
      const scroller = page.locator(".ob-scroll");
      const history = page.getByRole("button", { name: "History", exact: true });
      // The virtual list updates its trailing window once the scroller moves to the end.
      await expect
        .poll(async () => {
          const atEnd = await scroller.evaluate(async (el) => {
            el.scrollTop = el.scrollHeight;
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            return el.scrollHeight - el.clientHeight - el.scrollTop < 2;
          });
          return atEnd && (await history.isVisible());
        })
        .toBe(true);
      await tapCentre(page, history);
      await page.getByRole("heading", { name: "History" }).waitFor({ timeout: 2000 });
      await restore(page).tap({ timeout: 2000 });
      expect(await page.locator("body").getAttribute("data-draft-restored")).toBe("yes");
    } finally {
      await page.context().close();
    }
  });
}
