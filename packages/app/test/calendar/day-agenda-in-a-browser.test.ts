import { resolve } from "node:path";
import { chromium, expect as browserExpect, type Browser, type Locator, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { gardenGuests } from "./guest-fixture.js";
import { annualCardCases } from "./annual-card-in-a-browser.cases.js";
import { onePressOneActCases } from "./one-press-one-act-in-a-browser.cases.js";
import { calendarDeleteCases } from "./delete-in-a-browser.cases.js";
import { calendarChoiceCases } from "./calendar-choices-in-a-browser.cases.js";
import { calendarTimedTripCases } from "./timed-trips-in-a-browser.cases.js";
import { calendarEditAndDragCases } from "./edit-and-drag-in-a-browser.cases.js";
import { calendarLargerTextCases } from "./larger-text-in-a-browser.cases.js";
import { calendarMonthRangeCases } from "./month-range-in-a-browser.cases.js";
import { openCalRestPage } from "../states/calrest-page-open.js";
import { calendarBrowserCases } from "../../../../test/calendar-browser/cases.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

async function day(width: number, check: (page: Page) => Promise<void>) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  try {
    await openCalRestPage(page, "screen=day&viewport&state=long-title");
    await page.locator(".cd-day").waitFor();
    await check(page);
  } finally {
    await page.close();
  }
}
const views = [
  ["2", ".cw-week"],
  ["3", ".cal-mo"],
  ["4", ".cal-yr"],
] as const;
const panel = (page: Page) => page.locator(".cal-body-panel");
const toggle = (page: Page) => page.getByRole("button", { name: "Agenda", exact: true }).first();

it("opens the Agenda when Day has room and closes the automatic panel in other views", async () => {
  await day(1120, async (page) => {
    for (const [shortcut, view] of views) {
      await expect.poll(() => panel(page).count()).toBe(1);
      await page.keyboard.press(shortcut);
      await page.locator(view).waitFor();
      await expect.poll(() => panel(page).count()).toBe(0);
      await page.keyboard.press("1");
      await page.locator(".cd-day").waitFor();
    }
    await expect.poll(() => panel(page).count()).toBe(1);
    await page.setViewportSize({ width: 1119, height: 900 });
    await expect.poll(() => panel(page).count()).toBe(0);
  });
});

it("remembers closing a wide Day across reloads until the Agenda is explicitly reopened", async () => {
  await day(1440, async (page) => {
    await expect.poll(() => panel(page).count()).toBe(1);
    await panel(page).getByRole("button", { name: /close/i }).click();
    await expect.poll(() => panel(page).count()).toBe(0);
    await page.reload();
    await toggle(page).waitFor();
    expect(await panel(page).count()).toBe(0);
    await toggle(page).click();
    await expect.poll(() => panel(page).count()).toBe(1);
    await page.keyboard.press("2");
    await page.locator(".cw-week").waitFor();
    await expect.poll(() => panel(page).count()).toBe(1);
    await page.reload();
    await expect.poll(() => panel(page).count()).toBe(1);
  });
});

it("keeps a compact Agenda opened by keyboard beside the other calendar views", async () => {
  await day(1024, async (page) => {
    expect(await panel(page).count()).toBe(0);
    await page.keyboard.press("g");
    await page.keyboard.press("a");
    await expect.poll(async () => (await panel(page).boundingBox())?.width).toBe(264);
    const title = panel(page).getByText(/Autumn field work planning/);
    await title.waitFor();
    const fit = await title.evaluate((el) => {
      const scroll = el.closest(".cal-body-panel")!;
      const row = el.closest(".oh-erow")!;
      const title = el.getBoundingClientRect();
      const time = row.querySelector("time")!.getBoundingClientRect();
      const words = row.querySelector(".oh-erow-first")!.getBoundingClientRect();
      return {
        fullWidth: title.width >= words.width - 1,
        timeBelow: time.top >= title.bottom,
        twoLines: Math.abs(title.height - 2 * parseFloat(getComputedStyle(el).lineHeight)) < 1,
        cut: el.scrollHeight > el.clientHeight,
        fits:
          scroll.scrollWidth <= scroll.clientWidth &&
          document.documentElement.scrollWidth <= window.innerWidth,
      };
    });
    expect(fit).toEqual({ fullWidth: true, timeBelow: true, twoLines: true, cut: true, fits: true });
    for (const [shortcut, view] of views) {
      await page.keyboard.press(shortcut);
      await page.locator(view).waitFor();
      await expect.poll(() => panel(page).count()).toBe(1);
    }
    await page.keyboard.press("Escape");
    await expect.poll(() => panel(page).count()).toBe(0);
  });
});

it("keeps the phone Agenda as its own place", async () => {
  await day(390, async (page) => {
    expect(await panel(page).count()).toBe(0);
    await page.keyboard.press("g");
    await page.keyboard.press("a");
    await page.locator(".cal-ag[data-device=phone]").waitFor();
    expect(await panel(page).count()).toBe(0);
  });
});

it.each([
  { place: "strip", width: 320, zoom: 1.5, key: "screen=day&device=phone&weeks=1" },
  { place: "strip", width: 390, zoom: 1, key: "screen=day&device=phone" },
  { place: "rail", width: 1440, zoom: 1, key: "screen=week&weeks=1" },
  { place: "year", width: 320, zoom: 1.5, key: "screen=year&device=phone&weeks=1" },
])("keeps every day's disc as high as it is wide: $place at $width px, text $zoom", async (at) => {
  const page = await browser.newPage({
    viewport: { width: at.width, height: 900 },
    hasTouch: at.width < 600,
  });
  try {
    await openCalRestPage(page, `${at.key}&viewport`);
    await page.locator("html").evaluate((el: HTMLElement, zoom) => {
      el.style.setProperty("zoom", String(zoom));
      el.style.setProperty("--ui-zoom", String(zoom));
    }, at.zoom);
    const discs = page.locator(".oh-mini-disc:visible");
    await discs.first().waitFor();
    const uneven = await discs.evaluateAll((all) =>
      all.flatMap((el) => {
        const { width, height } = el.getBoundingClientRect();
        return Math.abs(width - height) > 0.5 || width < 10
          ? [`${el.textContent}: ${width} x ${height}`]
          : [];
      }),
    );
    expect(uneven).toEqual([]);
  } finally {
    await page.close();
  }
});

it.each(["en", "de"])("fits seven %s weekday and date headings at enlarged text size", async (lang) => {
  const page = await browser.newPage({
    viewport: { width: 600, height: 800 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    await openCalRestPage(page, `screen=week&device=phone&viewport&lang=${lang}&zone2=1`);
    await page.locator("html").evaluate((el: HTMLElement) => {
      el.style.setProperty("zoom", "1.5");
      el.style.setProperty("--ui-zoom", "1.5");
    });
    const days = page.locator(".oh-tg-day:visible");
    await browserExpect(days).toHaveCount(7);
    const overflow = await days.evaluateAll((buttons) =>
      buttons.flatMap((button) => {
        const box = button.getBoundingClientRect();
        return [...button.children].flatMap((child) => {
          const words = document.createRange();
          words.selectNodeContents(child);
          return [child.getBoundingClientRect(), words.getBoundingClientRect()]
            .filter(
              (rect) =>
                rect.left < box.left - 1 ||
                rect.right > box.right + 1 ||
                rect.top < box.top - 1 ||
                rect.bottom > box.bottom + 1,
            )
            .map(() => child.textContent);
        });
      }),
    );
    expect(overflow).toEqual([]);
  } finally {
    await page.close();
  }
});

it.each([840, 1024])(
  "keeps the narrow desktop week consecutive and the New event icon clear at %i pixels",
  async (width) => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await openCalRestPage(page, "screen=week&viewport&state=writable");
      await page.locator(".cw-week").waitFor();
      const create = page.locator(".oh-dock-write");
      await browserExpect(create).toBeVisible();
      expect.soft(await page.locator(".oh-tg").getAttribute("data-crease")).toBeNull();
      expect.soft(await create.locator(".oh-key:visible").count()).toBe(0);
    } finally {
      await page.close();
    }
  },
);

it("keeps the wide Agenda time beside a long title while it wraps", async () => {
  await day(1440, async (page) => {
    const title = panel(page).getByText(/Autumn field work planning/);
    const layout = await title.evaluate((el) => {
      const time = el.closest(".oh-erow")!.querySelector("time")!.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      const visibleLines = [...range.getClientRects()].filter(
        (rect) => rect.top >= box.top && rect.top < box.bottom,
      );
      const lines = new Set(visibleLines.map((rect) => rect.top)).size;
      return { beside: time.left >= box.right && time.top < box.bottom, lines };
    });
    expect(layout).toEqual({ beside: true, lines: 2 });
  });
});

it.each([
  { width: 1440, height: 900, phone: false, scheme: "light", lang: "en", label: "Invitees" },
  { width: 1440, height: 900, phone: false, scheme: "dark", lang: "de", label: "Eingeladene" },
  { width: 390, height: 780, phone: true, scheme: "light", lang: "de", label: "Eingeladene" },
  { width: 390, height: 780, phone: true, scheme: "dark", lang: "en", label: "Invitees" },
])(
  "shows the inline guest list at $width px in $scheme ($lang)",
  async ({ width, height, phone, scheme, lang, label }) => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone });
    try {
      await openCalRestPage(
        page,
        `screen=day&viewport&state=garden-guests&open=garden-workshop&scheme=${scheme}&lang=${lang}`,
      );
      const event = page.getByRole("dialog", { name: "Garden workshop" });
      const trigger = event.getByRole("button", { name: label });
      const guests = event.getByRole("region", { name: label });
      await browserExpect(event).toBeVisible();
      await browserExpect(trigger).toHaveAttribute("aria-expanded", "false");
      await browserExpect(guests).toHaveCount(0);
      await trigger.focus({ timeout: 3000 });
      await page.keyboard.press("Enter");
      await browserExpect(trigger).toHaveAttribute("aria-expanded", "true");
      await browserExpect(trigger).toBeFocused();
      await browserExpect(guests).toBeVisible({ timeout: 2500 });
      await browserExpect(page.getByRole("dialog", { name: label })).toHaveCount(0);
      await browserExpect(guests.getByRole("listitem")).toHaveCount(gardenGuests.length + 1);
      const last = guests.getByRole("listitem").last();
      await last.scrollIntoViewIfNeeded();
      await browserExpect(last).toBeInViewport();
      const card = await event.boundingBox();
      const list = await guests.boundingBox();
      expect(list).not.toBeNull();
      expect(list!.x).toBeGreaterThan(card!.x);
      expect(list!.x + list!.width).toBeLessThanOrEqual(card!.x + card!.width);
      await trigger.focus();
      await page.keyboard.press("Space");
      await browserExpect(guests).toHaveCount(0);
      await browserExpect(trigger).toHaveAttribute("aria-expanded", "false");
      await browserExpect(event).toBeVisible();
      await browserExpect(trigger).toBeFocused();
    } finally {
      await page.close();
    }
  },
);

it("keeps Save and Cancel clear of Undo while editing an afternoon event", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
  try {
    await openCalRestPage(page, "screen=day&viewport&record-times&day=2026-11-10&undo");
    await page
      .getByRole("button", { name: /Poster review/ })
      .first()
      .click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Edit event" });
    await editor.getByRole("textbox").first().fill("Poster review and printing");
    for (const name of ["Save", "Cancel"]) {
      await editor.getByRole("button", { name, exact: true }).click({ trial: true, timeout: 2000 });
    }
    await page.getByRole("button", { name: "Undo", exact: true }).click({ trial: true, timeout: 2000 });
  } finally {
    await page.close();
  }
});

it("keeps Month wider than Invitations when a reply fails", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
  try {
    await openCalRestPage(
      page,
      "screen=invitations&viewport&over=month&lang=de&open=ev-techcheck&state=reply-refused",
    );
    const invitations = page.locator(".oh-calside");
    await browserExpect(invitations.getByRole("button", { name: "Erneut versuchen" }).first()).toBeVisible();
    const month = await page.locator(".cal-body-view").boundingBox();
    const panel = await invitations.boundingBox();
    expect(month!.width).toBeGreaterThan(panel!.width);
  } finally {
    await page.close();
  }
});

it("keeps the event title on the card's top line beside its controls", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await openCalRestPage(page, "screen=invitations&viewport&open=ev-techcheck");
    const card = page.getByRole("dialog", { name: "Tech check, main hall" });
    const heading = card.getByRole("heading", { name: "Tech check, main hall" });
    const actions = card.locator(".oh-ecard-head-actions .oh-button");
    await browserExpect(heading).toBeVisible();
    await browserExpect.poll(() => actions.count()).toBeGreaterThan(0);
    const header = await card.locator(":scope > .oh-ecard-head").first().boundingBox();
    const title = await heading.boundingBox();
    const controls = await actions.nth(0).boundingBox();
    expect(header).not.toBeNull();
    expect(title).not.toBeNull();
    expect(controls).not.toBeNull();
    expect(title!.y - header!.y).toBeLessThan(16);
    expect(Math.abs(title!.y - controls!.y)).toBeLessThan(8);

    await page.close();
    const longPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await openCalRestPage(longPage, "screen=day&viewport&state=long-title&open=garden-orientation");
      const longCard = longPage.getByRole("dialog", {
        name: "Autumn field work planning and volunteer orientation for the north garden",
      });
      const longHeading = longCard.getByRole("heading");
      const edit = longCard.getByRole("button", { name: "Edit" });
      await browserExpect(longHeading).toBeVisible();
      await browserExpect(edit).toBeVisible();
      const longBox = await longHeading.boundingBox();
      const editBox = await edit.boundingBox();
      expect(longBox).not.toBeNull();
      expect(editBox).not.toBeNull();
      expect(longBox!.height).toBeGreaterThan(longBox!.width / 3);
      expect(longBox!.x + longBox!.width).toBeLessThanOrEqual(editBox!.x - 1);
    } finally {
      await longPage.close();
    }
  } finally {
    if (!page.isClosed()) await page.close();
  }
});

it("keeps a phone event title and details in the sheet header", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true });
  try {
    await openCalRestPage(page, "screen=day&viewport&device=phone&state=long-title&open=garden-orientation");
    const card = page.locator('.oh-ecard[data-frame="sheet"]');
    const heading = card.getByRole("heading");
    const when = card.locator(".oh-ecard-when");
    const box = await card.boundingBox();
    const titleBox = await heading.boundingBox();
    expect(box).not.toBeNull();
    expect(titleBox).not.toBeNull();
    expect(await heading.isVisible()).toBe(true);
    expect(await when.isVisible()).toBe(true);
    expect(titleBox!.y).toBeLessThan(box!.y + 60);
    expect(titleBox!.y + titleBox!.height).toBeLessThanOrEqual(box!.y + box!.height);
  } finally {
    await page.close();
  }
});

it("keeps the open invitation facts within the tablet panel", async () => {
  const page = await browser.newPage({ viewport: { width: 1032, height: 1100 }, hasTouch: true });
  try {
    await openCalRestPage(page, "screen=invitations&viewport&device=fold&open=ev-techcheck");
    const card = page.locator('.oh-ecard[data-frame="inline"]');
    await browserExpect(card.getByText("Makersfest, Hall 2, Zürich")).toBeVisible();
    await browserExpect(card.getByText("Petra Wyss")).toBeVisible();
    const fit = await card.evaluate((element) => {
      const place = element.querySelector(".oh-ecard-where")!;
      const box = element.closest('[role="listitem"]')!.getBoundingClientRect();
      return {
        usesFullWidth: Math.abs(element.getBoundingClientRect().width - box.width) < 1,
        line: getComputedStyle(place).whiteSpace,
        overflow: getComputedStyle(place).textOverflow,
      };
    });
    expect(fit).toEqual({ usesFullWidth: true, line: "nowrap", overflow: "ellipsis" });
  } finally {
    await page.close();
  }
});

it("keeps the first characters of a narrow week title and its full spoken name", async () => {
  const page = await browser.newPage({ viewport: { width: 1032, height: 1100 }, hasTouch: true });
  try {
    await openCalRestPage(page, "screen=invitations&viewport&device=fold&open=ev-techcheck");
    const chip = page.locator('.oh-ev[data-size="block"][data-record="ev-techcheck"]').first();
    await chip.waitFor();
    const title = chip.locator(".oh-ev-tt");
    await chip.evaluate((el) => {
      el.style.width = "62px";
    });
    await browserExpect(title).toHaveText(/^T[^…]*…$/);
    await chip.evaluate((el) => {
      el.style.width = "54px";
    });
    await browserExpect(title).toHaveText("T");
    await browserExpect(chip).toHaveAccessibleName(/Tech check, main hall/);
  } finally {
    await page.close();
  }
});

it("shows the start of a word that cannot fit in a floating event heading", async () => {
  const page = await browser.newPage({ viewport: { width: 1032, height: 1100 }, hasTouch: true });
  try {
    await openCalRestPage(page, "screen=invitations&viewport&device=fold&lang=de&open=ev-techcheck");
    const event = page.locator(".oh-ecard:not([data-frame])");
    const heading = event.getByRole("heading");
    const title = await heading.textContent();
    await heading.evaluate((el) => {
      el.style.boxSizing = "content-box";
      el.style.width = "36px";
    });
    await browserExpect(heading).toHaveText(/^T[^…]*…/);
    await browserExpect(event).toHaveAccessibleName(title!);
  } finally {
    await page.close();
  }
});

it("keeps the next word on its own line below an oversized word in a tall week block", async () => {
  const page = await browser.newPage({ viewport: { width: 1032, height: 1100 }, hasTouch: true });
  try {
    await openCalRestPage(page, "screen=invitations&viewport&device=fold&state=title-fit&open=ev-techcheck");
    const chip = page.locator('.oh-ev[data-size="block"][data-record="ev-techcheck"]').first();
    await chip.waitFor();
    await chip.evaluate((el) => {
      el.style.width = "90px";
    });
    const title = chip.locator(".oh-ev-tt");
    await browserExpect(title).toHaveText(/^A[^…]*…\s+heute$/);
    await browserExpect(chip).toHaveAccessibleName(/Ausstellungsrundgang heute/);
  } finally {
    await page.close();
  }
});

it("shows the title prefix on a narrow all-day chip", async () => {
  const page = await browser.newPage({ viewport: { width: 1032, height: 1100 }, hasTouch: true });
  try {
    await openCalRestPage(page, "screen=week&viewport&device=fold&state=all");
    const chip = page.locator('.oh-ev[data-size="pill"][data-record="ev-glaze"]').first();
    await chip.waitFor();
    await chip.evaluate((el) => {
      el.style.width = "64px";
    });
    await browserExpect(chip.locator(".oh-ev-tt")).toHaveText(/^G[^…]*…$/);
    await browserExpect(chip).toHaveAccessibleName(/Glaze order #2291 arrives/);
  } finally {
    await page.close();
  }
});

it.each(["en", "de"])(
  "draws the start of each overlapping week title beside Invitations in %s",
  async (lang) => {
    const page = await browser.newPage({ viewport: { width: 1032, height: 1100 }, hasTouch: true });
    try {
      await openCalRestPage(
        page,
        `screen=invitations&viewport&device=fold&state=overlap-titles&lang=${lang}&open=ev-techcheck`,
      );
      await page.evaluate(() => document.fonts.ready);
      for (const [record, initial] of [
        ["ev-stand-setup", "S"],
        ["ev-techcheck", "T"],
        ["ev-print-review", "P"],
      ]) {
        const chip = page.locator(`.oh-ev[data-size="block"][data-record="${record}"]`);
        const title = chip.locator(".oh-ev-tt");
        await expect
          .poll(() =>
            title.evaluate((element) => {
              const first = document.createRange();
              first.setStart(element.firstChild!, 0);
              first.setEnd(element.firstChild!, 1);
              const glyph = first.getBoundingClientRect();
              const box = element.getBoundingClientRect();
              const block = element.closest("button")!.getBoundingClientRect();
              return {
                initial: element.textContent?.[0],
                narrow: block.width > 0 && block.width < 24,
                fits: glyph.right <= Math.min(box.right, block.right),
              };
            }),
          )
          .toEqual({ initial, narrow: true, fits: true });
      }
    } finally {
      await page.close();
    }
  },
);

annualCardCases(() => browser);
onePressOneActCases(() => browser);
calendarChoiceCases(() => browser);
calendarDeleteCases();
calendarEditAndDragCases(() => browser);
calendarMonthRangeCases();
calendarLargerTextCases(() => browser);
calendarTimedTripCases(() => browser);
calendarBrowserCases();

it("keeps the phone new-event sheet above the software keyboard", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await openCalRestPage(page, "screen=month&viewport");
    await page.evaluate(() => document.documentElement.style.setProperty("--kb", "300px"));
    await page.getByRole("button", { name: "New event", exact: true }).click();
    const sheet = page.locator(".oh-qa-wrap");
    await browserExpect(sheet).toBeVisible();
    const box = await sheet.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y + box!.height).toBeLessThanOrEqual(844 - 299);
  } finally {
    await page.close();
  }
}, 20_000);

it("keeps the time at the top of a Day scrolled to its evening when the window grows shorter", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await openCalRestPage(page, "screen=day&viewport&device=phone");
    const hours = page.getByRole("region", { name: "The day's hours", exact: true });
    const scroller = page.locator("[data-today-scroll]");
    await browserExpect(hours).toBeVisible();
    const column = hours.getByRole("group").first();
    const hourHeight = async () => (await column.boundingBox())!.height / 24;
    const firstMinute = async () =>
      ((await scroller.evaluate((el) => el.scrollTop)) / (await hourHeight())) * 60;
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.waitForTimeout(200);
    const before = await firstMinute();
    const rowHeight = await hourHeight();
    expect(before).toBeGreaterThan(12 * 60);
    await page.setViewportSize({ width: 390, height: 600 });
    await expect.poll(hourHeight).not.toBe(rowHeight);
    await page.waitForTimeout(200);
    expect(Math.abs((await firstMinute()) - before)).toBeLessThan(15);
  } finally {
    await page.close();
  }
}, 20_000);

it("shows the rail's week numbers whole beside their rows", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await openCalRestPage(page, "screen=week&viewport&weeks=1");
    const weeks = page.getByRole("button", { name: /^Week \d+$/ });
    await weeks.first().waitFor();
    const seen = await weeks.evaluateAll((buttons) =>
      buttons.map((button) => {
        const r = button.getBoundingClientRect();
        const hits = [r.left + 1, r.right - 1].map((x) => document.elementFromPoint(x, r.top + r.height / 2));
        return {
          week: button.getAttribute("aria-label"),
          whole: hits.every((hit) => !!hit && button.contains(hit)),
        };
      }),
    );
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.filter(({ whole }) => !whole)).toEqual([]);
  } finally {
    await page.close();
  }
}, 20_000);

it.each([
  ["desktop", 1440, 1000],
  ["phone", 390, 844],
] as const)(
  "asks the place lookup while a place is typed on the %s",
  async (device, width, height) => {
    const page = await browser.newPage({ viewport: { width, height } });
    try {
      await openCalRestPage(page, `screen=day&viewport&device=${device}`);
      await page.getByRole("button", { name: "New event", exact: true }).first().click();
      const editor = page.getByRole("dialog", { name: "New event" });
      await editor.getByRole("textbox", { name: "New event" }).fill("Walk");
      await editor.getByRole("button", { name: "Place", exact: true }).click();
      const place = page.getByRole("combobox", { name: "Place" });
      await place.click();
      await page.keyboard.type("Quartz", { delay: 30 });
      const list = page.getByRole("listbox", { name: "Place suggestions" });
      await browserExpect(list.getByRole("option", { name: /Quartz Hall/ })).toBeVisible();
      await browserExpect(page.locator("body")).toHaveAttribute("data-place-asked", "Quartz");
      await page.keyboard.press("ArrowDown");
      await browserExpect(list.getByRole("option", { selected: true })).toHaveCount(1);
    } finally {
      await page.close();
    }
  },
  20_000,
);

/* A calendar account's menus on a phone stay clear of the frame's report: on a phone a menu comes up from the foot as
   a sheet, where the report (an Undo still offered) also stands. */
async function settings(check: (page: Page) => Promise<void>) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await openCalRestPage(page, "screen=calsettings&device=phone&viewport&undo");
    await page.getByRole("button", { name: /mila@lichtgrat/ }).click();
    await check(page);
  } finally {
    await page.close();
  }
}

/** The control's box and the report's box share no point. */
async function clearOfReport(page: Page, control: Locator, name: string) {
  await control.waitFor();
  const report = (await page.getByRole("status").filter({ hasText: "Event updated" }).boundingBox())!;
  const box = (await control.boundingBox())!;
  const apart =
    report.y + report.height <= box.y ||
    box.y + box.height <= report.y ||
    report.x + report.width <= box.x ||
    box.x + box.width <= report.x;
  expect(apart, `${name} stands clear of the report`).toBe(true);
}

it("keeps the rename card's name field and Save clear of the report", async () => {
  await settings(async (page) => {
    await page.getByRole("button", { name: "Mila", exact: true }).click();
    await clearOfReport(page, page.getByRole("menuitem", { name: "Rename" }), "Rename");
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await clearOfReport(page, page.getByRole("textbox", { name: "Name here" }), "The name field");
    await clearOfReport(page, page.getByRole("button", { name: "Save", exact: true }), "Save");
  });
}, 30_000);

it("keeps the calendar's colours clear of the report", async () => {
  await settings(async (page) => {
    await page.getByRole("button", { name: "Mila", exact: true }).click();
    await page.getByRole("menuitem", { name: "Colour" }).click();
    const colours = page.getByRole("menuitemradio");
    await colours.first().waitFor();
    for (const colour of await colours.all()) await clearOfReport(page, colour, "A colour");
  });
}, 30_000);

it("keeps the account's Remove question clear of the report", async () => {
  await settings(async (page) => {
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await clearOfReport(page, page.getByRole("menuitem", { name: "Remove" }), "Remove");
  });
}, 30_000);

it.each([
  [360, 780],
  [390, 780],
  [390, 920],
])("keeps a partly visible Day event tappable at %i × %i", async (width, height) => {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  try {
    await openCalRestPage(page, "screen=day&device=phone&viewport&state=crowded-day");
    await page.getByRole("button", { name: "1 more notice" }).waitFor({ timeout: 2500 });
    const grid = page.locator(".oh-tg-scroll");
    const event = grid.getByRole("button", { name: /^Timed visit/ });
    await event.waitFor();
    const scrollTop = () => grid.evaluate((node) => node.scrollTop);
    await event.evaluate((node) => {
      const scroll = node.closest(".oh-tg-scroll")!;
      scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 26;
    });
    const jump = page.locator('.oh-tg-edge[data-side="above"] .oh-oos').first();
    await jump.waitFor({ timeout: 2500 });
    const before = await scrollTop();
    const box = (await event.boundingBox())!;
    const strip = (await grid.boundingBox())!;
    // The line of what is earlier stands over the hours' edge; under it the event is its own control to its full width.
    const point = { x: box.x + box.width * 0.86, y: strip.y + 34 + 4 };
    expect(box.y, "its first line is behind the line of what is earlier").toBeLessThan(strip.y + 34);
    expect(box.x + box.width, "the event has the whole day's width").toBeGreaterThan(width - 24);
    const line = (await jump.boundingBox())!;
    expect(line.y + line.height).toBeLessThan(point.y);
    expect(box.y + box.height).toBeGreaterThan(point.y);
    const targetsEvent = await event.evaluate(
      (node, { x, y }) => node.contains(document.elementFromPoint(x, y)),
      point,
    );
    expect(targetsEvent, "the event must be the control at the tap point").toBe(true);
    await page.touchscreen.tap(point.x, point.y);
    const details = page.getByRole("dialog", { name: "Timed visit" });
    await details.waitFor({ timeout: 2500 });
    expect(await scrollTop()).toBe(before);
    await page.keyboard.press("Escape");
    await details.waitFor({ state: "hidden", timeout: 2500 });
    await grid.evaluate((node, offset) => {
      node.scrollTop = offset;
    }, before);
    await jump.tap({ timeout: 2500 });
    await expect.poll(scrollTop).toBeLessThan(before);
  } finally {
    await page.close();
  }
});

const phoneDateFits = { spill: false, inHead: true, twoLinesAtMost: true };

function phoneDateFit(title: Locator) {
  return title.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const head = el.closest("header")!.getBoundingClientRect();
    const words = document.createRange();
    words.selectNodeContents(el);
    const visible = Array.from(words.getClientRects()).filter((rect) => rect.width > 0);
    return {
      spill: visible.some((rect) => rect.left < box.left - 1 || rect.right > box.right + 1),
      inHead: box.top >= head.top && box.bottom <= head.bottom,
      twoLinesAtMost: (el as HTMLElement).offsetHeight <= 2 * parseFloat(getComputedStyle(el).lineHeight) + 1,
    };
  });
}

it.each(["day", "week", "month"])(
  "keeps the phone %s date readable with every control present",
  async (view) => {
    for (const width of [360, 390, 412]) {
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      try {
        for (const scheme of ["light", "dark"]) {
          const lang = scheme === "light" ? "en" : "de";
          const day = "2027-09-29";
          await openCalRestPage(
            page,
            `screen=${view}&device=phone&viewport&day=${day}&scheme=${scheme}&lang=${lang}`,
          );
          const names =
            lang === "en"
              ? {
                  date: /go to a date/,
                  before: "Before",
                  after: "After",
                  today: "Today",
                  bell: /to answer, Invitations/,
                  more: "More",
                }
              : {
                  date: /zu einem Datum/,
                  before: "Zurück",
                  after: "Weiter",
                  today: "Heute",
                  bell: /zu beantworten, Einladungen/,
                  more: "Mehr",
                };
          const header = page
            .locator("header")
            .filter({ has: page.getByRole("button", { name: names.date }) });
          const title = header.getByRole("button", { name: names.date });
          await browserExpect(title).toBeVisible();
          await page.evaluate(() => document.fonts.ready);
          expect(await page.evaluate(() => window.innerWidth)).toBe(width);
          const captures = process.env.OHMAIL_LAYOUT_CAPTURES;
          if (captures)
            await header.screenshot({ path: resolve(captures, `${view}-${width}-${scheme}.png`) });
          const label = `${width}px ${scheme}`;
          expect.soft(await phoneDateFit(title), label).toEqual(phoneDateFits);
          await title.tap({ trial: true });
          for (const name of [names.before, names.after, names.today, names.bell, names.more]) {
            const control = header.getByRole("button", { name });
            await browserExpect(control).toBeInViewport({ ratio: 1 });
            await control.tap({ trial: true });
          }
          const initial = await title.getAttribute("aria-label");
          await header.getByRole("button", { name: names.after, exact: true }).tap();
          await browserExpect(title).not.toHaveAttribute("aria-label", initial!);
          await header.getByRole("button", { name: names.before, exact: true }).tap();
          await browserExpect(title).toHaveAttribute("aria-label", initial!);
          await header.getByRole("button", { name: names.today, exact: true }).tap();
          await browserExpect(title).not.toHaveAttribute("aria-label", initial!);
        }
      } finally {
        await page.close();
      }
    }
  },
  60_000,
);

it.each([
  { face: "mono", zoom: 1, view: "day" },
  { face: "mono", zoom: 1, view: "week" },
  { face: "paper", zoom: 1.1, view: "day" },
  { face: "paper", zoom: 1.1, view: "week" },
  { face: "paper", zoom: 1.1, view: "month" },
])("fits the German phone $view date in $face at text scale $zoom", async ({ face, zoom, view }) => {
  const page = await browser.newPage({
    viewport: { width: 360, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    await openCalRestPage(page, `screen=${view}&device=phone&viewport&day=2027-09-30&face=${face}&lang=de`);
    const title = page.getByRole("button", { name: /zu einem Datum/ });
    await browserExpect(title).toBeVisible();
    await page.locator("html").evaluate((root, scale) => {
      root.style.setProperty("zoom", String(scale));
      root.style.setProperty("--ui-zoom", String(scale));
    }, zoom);
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => window.innerWidth)).toBe(360);
    const header = page.locator("header").filter({ has: title });
    const captures = process.env.OHMAIL_LAYOUT_CAPTURES;
    if (captures) await header.screenshot({ path: resolve(captures, `${face}-${zoom}-${view}.png`) });
    expect.soft(await phoneDateFit(title)).toEqual(phoneDateFits);
    for (const name of [
      /zu einem Datum/,
      "Zurück",
      "Weiter",
      "Heute",
      /zu beantworten, Einladungen/,
      "Mehr",
    ]) {
      const button = header.getByRole("button", { name });
      await browserExpect(button).toBeInViewport({ ratio: 1 });
      await button.tap({ trial: true });
    }
  } finally {
    await page.close();
  }
});

it("fits the full German quick entry hint beside the close button on a phone", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await openCalRestPage(page, "screen=day&viewport&device=phone&lang=de");
    await page.getByRole("button", { name: "Neuer Termin", exact: true }).first().click();
    const field = page.getByRole("textbox", { name: "Neuer Termin" });
    const spare = await field.evaluate(async (input: HTMLInputElement) => {
      await document.fonts.ready;
      const style = getComputedStyle(input, "::placeholder");
      const sample = document.createElement("span");
      sample.style.fontFamily = style.fontFamily;
      sample.style.fontSize = style.fontSize;
      sample.style.fontWeight = style.fontWeight;
      sample.style.fontVariationSettings = style.fontVariationSettings;
      sample.style.letterSpacing = style.letterSpacing;
      sample.style.whiteSpace = "pre";
      sample.textContent = input.placeholder;
      input.after(sample);
      return input.clientWidth - sample.getBoundingClientRect().width;
    });
    expect(spare).toBeGreaterThanOrEqual(0);
  } finally {
    await page.close();
  }
});

async function novemberDraft(browser: Browser, width: number, lang: string) {
  const phone = width === 390;
  const page = await browser.newPage({
    viewport: { width, height: phone ? 844 : 800 },
    hasTouch: phone,
    timezoneId: "Europe/Zurich",
  });
  await openCalRestPage(
    page,
    `screen=day&viewport&record-times&day=2026-11-12&lang=${lang}&device=${phone ? "phone" : "desktop"}&motion=full`,
  );
  await page
    .getByRole("button", { name: lang === "de" ? "Neuer Termin" : "New event", exact: true })
    .first()
    .click();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

it.each([390, 1024, 1280])("shows the whole zone list above a fresh draft at %i", async (width) => {
  const page = await novemberDraft(browser, width, "en");
  try {
    await page.getByRole("button", { name: "Time zone" }).click();
    const picker = page.getByRole("dialog", { name: "Time zone" });
    const rows = picker.getByRole("menuitemradio");
    await browserExpect(rows).toHaveCount(8);
    for (const row of [picker.getByRole("textbox"), rows.first(), rows.last()]) {
      await browserExpect(row).toBeInViewport({ ratio: 1, timeout: 2000 });
    }
  } finally {
    await page.close();
  }
});

async function expectJumpTime(text: Locator, time: string, title: string) {
  await browserExpect(text).toHaveText(`${time} ${title}`);
  const fits = await text.evaluate((el, clock) => {
    const sample = document.createElement("span");
    sample.textContent = clock + "…";
    sample.style.position = "absolute";
    el.after(sample);
    const required = sample.getBoundingClientRect().width;
    sample.remove();
    return el.clientWidth >= required || el.scrollWidth <= el.clientWidth;
  }, time);
  expect.soft(fits).toBe(true);
}

it("keeps the local time readable on the phone jump button before and after saving", async () => {
  const page = await novemberDraft(browser, 390, "en");
  try {
    await page.getByRole("textbox", { name: "New event" }).fill("Test");
    await page.getByRole("button", { name: "Time zone" }).click();
    await page.getByRole("textbox", { name: "Find a time zone" }).fill("Tokyo");
    await page.getByRole("menuitemradio", { name: "Asia/Tokyo" }).click();
    const jump = page.locator(".oh-oos-text").first();
    await expectJumpTime(jump, "02:00", "Test");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await browserExpect(page.getByRole("dialog", { name: "New event" })).toBeHidden();
    await expectJumpTime(jump, "02:00", "Test");
    await jump.click();
    await browserExpect(page.locator(".oh-tg-grid .oh-ev").filter({ hasText: "Test" })).toBeInViewport();
  } finally {
    await page.close();
  }
});

it("keeps both ends of the German invitation label inside the Day button", async () => {
  const page = await novemberDraft(browser, 1280, "de");
  try {
    const bell = page.locator(".oh-calhead .oh-doorbell");
    await browserExpect(bell.locator(".oh-doorbell-word")).toBeVisible();
    await browserExpect(bell).toContainText("zu beantworten");
    const date = page.locator(".oh-calhead-goto");
    expect(await date.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const fits = await bell.evaluate((button) => {
      const bounds = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      const children = [...button.children].filter((child) => child.clientWidth > 0);
      return children.every((child) => {
        const box = child.getBoundingClientRect();
        return (
          box.left >= bounds.left + parseFloat(style.paddingLeft) - 1 &&
          box.right <= bounds.right - parseFloat(style.paddingRight) + 1
        );
      });
    });
    expect(fits).toBe(true);
  } finally {
    await page.close();
  }
});

it("reserves the nearest time when four phone events are above the grid", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await openCalRestPage(page, "screen=day&device=phone&viewport&state=crowded-day");
    const grid = page.locator(".oh-tg-scroll");
    await grid.getByRole("button", { name: /^Timed visit/ }).waitFor();
    await grid.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    const jump = page.locator('.oh-oos[data-side="above"]');
    await browserExpect(jump.locator(".oh-oos-item")).toHaveCount(4);
    await expectJumpTime(jump.locator(".oh-oos-text").first(), "16:00", "Late visit");
  } finally {
    await page.close();
  }
});

for (const lang of ["en", "de"]) {
  it.each([1024, 1280])(
    "fits Week shortcuts and Close without scrolling in " + lang + " at %i",
    async (width) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await openCalRestPage(page, "screen=week&viewport&lang=" + lang);
        await page.locator(".cw-week").waitFor();
        await page.keyboard.press("?");
        const sheet = page.locator(".oh-keyhelp");
        await sheet.waitFor();
        const sizes = await sheet.evaluate((el) => ({
          overflow: el.scrollHeight - el.clientHeight,
          columns: Array.from(
            el.querySelectorAll(".oh-keyhelp-grid > div"),
            (col) => col.lastElementChild?.getBoundingClientRect().bottom,
          ),
        }));
        expect(sizes.overflow, JSON.stringify(sizes.columns)).toBe(0);
      } finally {
        await page.close();
      }
    },
  );
  it("clears the preview in both drag modes in " + lang, async () => {
    const page = await browser.newPage({ viewport: { width: 1024, height: 900 } });
    try {
      await openCalRestPage(page, "screen=week&viewport&lang=" + lang);
      const chip = page.locator('.oh-ev[data-record="ev-poster-review"]:visible').first();
      await chip.scrollIntoViewIfNeeded();
      const source = (await chip.boundingBox())!;
      const slot = (await page
        .locator('[data-cal-drop-kind=time][data-cal-drop-day="2026-11-11"]')
        .first()
        .boundingBox())!;
      const y = source.y + source.height / 2;
      await page.mouse.move(source.x + source.width / 2, y);
      await page.keyboard.down("Alt");
      await page.mouse.down();
      await page.mouse.move(slot.x + slot.width / 2, y + source.height, { steps: 8 });
      const label = page.locator(".cal-drag-when");
      await label.waitFor();
      for (const copying of [true, false]) {
        if (!copying) await page.keyboard.up("Alt");
        await browserExpect(label).toContainText(
          copying ? (lang === "de" ? "Termin kopieren" : "Copy event") : /^\D*11/,
        );
        const a = (await label.boundingBox())!;
        const b = (await page.locator('[data-drag="copy"]').first().boundingBox())!;
        expect
          .soft(
            a.y + a.height <= b.y || b.y + b.height <= a.y || a.x + a.width <= b.x || b.x + b.width <= a.x,
          )
          .toBe(true);
        expect(a.x >= 0 && a.y >= 0 && a.x + a.width <= 1024 && a.y + a.height <= 900).toBe(true);
      }
    } finally {
      await page.close();
    }
  });
  it.each([1024, 390])("keeps the access explanation readable in " + lang + " at %i", async (width) => {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    try {
      await openCalRestPage(
        page,
        "screen=day&device=" +
          (width === 390 ? "phone" : "desktop") +
          "&viewport&record-times&state=reader&open=ev-poster-review&lang=" +
          lang,
      );
      const reason = page
        .locator(".oh-ecard-value")
        .filter({ hasText: lang === "en" ? "viewing access" : "Kalenderanbieter" });
      await reason.waitFor();
      expect
        .soft(
          await reason.evaluate((el) =>
            Array.from(el.children).every((child) => child.scrollWidth <= child.clientWidth),
          ),
        )
        .toBe(true);
      await page.keyboard.press("ControlOrMeta+d");
      const result = page.locator(".oh-report-said").filter({ hasText: "Mila" });
      await result.waitFor({ timeout: 3500 });
      expect(
        await result.evaluate((el) => {
          const range = el.ownerDocument.createRange();
          range.selectNodeContents(el);
          return range.getBoundingClientRect().height < 30;
        }),
      ).toBe(true);
    } finally {
      await page.close();
    }
  });
}
