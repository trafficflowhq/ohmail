/**
 * WHAT THE READER ASKS FOR, IN A REAL BROWSER, over letters whose markup names pictures, styles, a typeface and a
 * link on hosts of their own (every host under `.example`). One conversation: a let-in sender, a sender waiting at
 * the gate, a name that claims a company, an address that could not be confirmed; pictures load by themselves. The
 * page is served on a routed http origin (on `file:` the proxy is never reached), and every request is recorded.
 * Nothing but the page and the proxy's own address may be asked, each picture under its own letter's id, and none
 * for the waiting or the claiming letter. Control: the let-in letter's pictures ARE asked for.
 */
import type { Page } from "@playwright/test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newsletter } from "./newsletter.js";
import { openPlacesPage } from "./places-pages.js";
import { openReaderPage } from "./reader-pages.js";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium, webkit } = require_("@playwright/test") as typeof import("@playwright/test");

const ORIGIN = "http://reader.states.invalid";
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
let html = "";
/** An 8 by 8 grey picture, as the proxy answers. */
const GIF = Buffer.from("R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64");

beforeAll(async () => {
  const states = (await import("./reader-states.mjs")) as { readerStatesPage: () => Promise<string> };
  html = await states.readerStatesPage();
  browser = await chromium.launch({ headless: process.env.OHMAIL_READER_HEADED !== "1" });
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

describe("the reader's requests in a real browser", () => {
  it("asks only the proxy, for a granted letter's own pictures under its own id", async () => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    const asked: string[] = [];
    page.on("request", (r) => asked.push(r.url()));
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === "/img") return route.fulfill({ status: 200, contentType: "image/gif", body: GIF });
      return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
    });
    await page.goto(`${ORIGIN}/?hostile=1&open=h-letin&screen=reading`);
    await page.waitForSelector('[data-conv-id="h-unconfirmed"][data-body-ready]', { timeout: 15_000 });
    await page.waitForTimeout(2_000);
    await page.close();

    const elsewhere = asked.filter((u) => new URL(u).origin !== ORIGIN);
    expect(elsewhere, "a request left for a host a letter names").toEqual([]);
    const pictures = asked.map((u) => new URL(u)).filter((u) => u.pathname === "/img");
    const others = asked.map((u) => new URL(u)).filter((u) => u.pathname !== "/img" && u.pathname !== "/");
    expect(others.map((u) => u.href)).toEqual([]);
    for (const u of pictures) {
      const mid = u.searchParams.get("mid")!;
      expect(["h-letin", "h-unconfirmed"], `a picture asked under ${mid}`).toContain(mid);
      // Its own pictures, styles' pictures and typeface: hosts its own markup names, never a sibling's.
      expect(new URL(u.searchParams.get("u")!).hostname, "a picture asked under another letter's id").toMatch(
        new RegExp(`^(pix|css|font)\\.${mid}\\.example$`),
      );
    }
    const of = (mid: string) => pictures.filter((u) => u.searchParams.get("mid") === mid).length;
    expect(of("h-letin"), "the let-in letter's pictures were not asked for").toBeGreaterThan(0);
    // The tracking pixel stays blank with the account's pixel switch off.
    expect(pictures.filter((u) => u.searchParams.get("u")!.endsWith("/t.gif"))).toEqual([]);
    expect(of("h-waiting")).toBe(0);
    expect(of("h-claims")).toBe(0);
  }, 60_000);
});

it.each([
  ["desktop", 1440, "en", "Tracker blocked", "A tracking pixel was blocked."],
  ["phone", 390, "de", "Tracker blockiert", "Ein Tracking-Pixel wurde blockiert."],
] as const)(
  "the %s shield uses only an icon and discloses the full sentence",
  async (device, width, lang, caption, sentence) => {
    const page = await browser!.newPage({ viewport: { width, height: 900 }, hasTouch: device === "phone" });
    try {
      await openReaderPage(page, `screen=reading&open=lt-journal&device=${device}&lang=${lang}`);
      const shield = page.getByRole("button", { name: caption });
      await shield.waitFor();
      if (device === "desktop") await shield.hover();
      expect(await shield.textContent()).toBe("");
      // Measure the icon after the reading pane has stopped sliding.
      await shield.evaluate(async (el) => {
        const motion = el.ownerDocument
          .getAnimations()
          .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime));
        await Promise.allSettled(motion.map((a) => a.finished));
      });
      expect((await shield.boundingBox())!.width).toBeLessThanOrEqual(32);
      expect(await shield.getAttribute("data-tip")).toBe(sentence);
      await (device === "phone" ? shield.tap() : shield.click());
      const dialog = page.getByRole("dialog", { name: caption });
      await dialog.getByRole("note").waitFor();
      expect(await dialog.getByRole("note").textContent()).toBe(sentence);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(await shield.evaluate((button) => button === document.activeElement)).toBe(true);
    } finally {
      await page.close();
    }
  },
  60_000,
);

it.each([
  ["en", "to you ("],
  ["de", "an dich ("],
] as const)(
  "shows the own address in expanded recipient details in %s",
  async (lang, words) => {
    const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    try {
      await openReaderPage(page, `screen=reading&open=lt-journal&device=phone&lang=${lang}`);
      const head = page.locator('[data-conv-id="lt-journal"] .oh-messagehead');
      const to = head.locator(".oh-messagehead-to");
      await to.waitFor();
      const ownAddress = await to.locator("button[data-tip]").getAttribute("data-tip");
      expect(ownAddress).toMatch(/@/);
      expect(await to.locator("[data-own]").innerText()).toBe(lang === "de" ? "dich" : "you");
      const details = to.locator("button[data-details]");
      await details.tap();
      await head.locator(".oh-messagehead-lines").waitFor();
      expect(await to.textContent()).toContain(words);
      expect(await to.textContent()).toContain(ownAddress?.match(/<([^>]+)>$/)?.[1] ?? ownAddress);
    } finally {
      await page.close();
    }
  },
  60_000,
);

async function openRendering(page: Page, query: string, requested: string[] = [], status = () => 200) {
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === "/img") {
      requested.push(new URL(url.searchParams.get("u")!).pathname);
      const code = status();
      return route.fulfill(
        code === 200
          ? { status: code, contentType: "image/gif", body: GIF }
          : { status: code, contentType: "text/plain", body: "Temporarily unavailable." },
      );
    }
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
  });
  await page.goto(`${ORIGIN}/?screen=reading&${query}`);
}

async function enterSearchHit(page: Page, subject: string, id: string) {
  const field = page.getByPlaceholder("Search", { exact: true });
  await field.fill(subject);
  await page.locator(`[data-hit="${id}"]`).waitFor({ state: "attached", timeout: 5000 });
  await field.press("Enter");
}

it("pages the phone reader from its chrome and leaves an inline editor alone", async () => {
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await openRendering(page, "read=1&open=rd-a&solo=1&device=phone&search");
    await enterSearchHit(page, "Open studio: the plan", "rd-a");
    const port = page.locator("[data-reading-scroll]");
    const top = () => port.evaluate((el) => el.scrollTop);
    await port.waitFor();
    // The scrollport can mount before the search hit's deferred body.
    await expect.poll(() => port.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(250);
    await page.keyboard.press("PageDown");
    await expect.poll(top).toBeGreaterThan(250);
    await page.keyboard.press("PageUp");
    await expect.poll(top).toBe(0);
    await page.getByRole("button", { name: "Reply", exact: true }).first().focus();
    await page.keyboard.press("PageDown");
    await expect.poll(top).toBeGreaterThan(250);
    await port.evaluate((el) => {
      const edit = document.createElement("textarea");
      edit.style.position = "sticky";
      edit.style.top = "60px";
      el.prepend(edit);
      edit.focus({ preventScroll: true });
    });
    const before = await top();
    const claimed = await page.locator("textarea:focus").evaluate((el) => {
      return !el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "PageUp", bubbles: true, cancelable: true }),
      );
    });
    expect(claimed).toBe(false);
    expect(await top()).toBeCloseTo(before, -1);
  } finally {
    await page.close();
  }
});

it.each([1440, 390])("restores the selected thread square after reload at %i pixels", async (width) => {
  const phone = width === 390;
  const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch: phone });
  try {
    await openRendering(page, `read=1&open=rd-a&history&device=${phone ? "phone" : "desktop"}`);
    const square = page.getByRole("button", { name: /^Message 3 of 5/ });
    await square.click();
    await expect.poll(() => square.getAttribute("aria-current")).toBe("true");
    const port = page.locator("[data-reading-scroll]");
    const middle = page.getByText("Line 15 of the middle letter.", { exact: true });
    await middle.evaluate(async (el) => {
      const scroll = el.closest("[data-reading-scroll]")!;
      const stopped = new Promise<void>((resolve) =>
        scroll.addEventListener("scrollend", () => resolve(), { once: true }),
      );
      scroll.scrollTop += el.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 190;
      await stopped;
    });
    const offset = async () => (await middle.boundingBox())!.y - (await port.boundingBox())!.y;
    await expect.poll(offset).toBeCloseTo(190, -1);
    await page.reload();
    await expect.poll(() => square.getAttribute("aria-current")).toBe("true");
    await expect.poll(offset).toBeCloseTo(190, -1);
    expect(
      await middle.evaluate((el) => {
        const body = el.getBoundingClientRect();
        const port = el.closest("[data-reading-scroll]")!.getBoundingClientRect();
        return body.top < port.bottom && body.bottom > port.top;
      }),
    ).toBe(true);

    await page.evaluate(() => {
      const next = new URL(location.href);
      next.searchParams.set("otherAccount", "1");
      history.replaceState(history.state, "", next);
    });
    await page.reload();
    const newest = page.getByRole("button", { name: /^Message 5 of 5/ });
    await expect.poll(() => newest.getAttribute("aria-current")).toBe("true");
  } finally {
    await page.close();
  }
});

it.each(["&solo=1", ""])(
  "keeps a numbered paragraph visible through either format change (%s)",
  async (solo) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await openRendering(page, `read=1&open=rd-a&rendering=long${solo}`);
      if (!solo) await page.getByRole("button", { name: /^Message 1 of 3/ }).click();
      const letter = page.locator('[data-conv-id="rd-a"]');
      const plain = letter.getByText("Survey station 40 recorded the conditions beside the marsh.", {
        exact: true,
      });
      const design = letter.getByRole("button", { name: "Show original" });
      await design.focus();
      await plain.evaluate((el) => {
        const port = el.closest("[data-reading-scroll]")!;
        port.scrollTop += el.getBoundingClientRect().top - port.getBoundingClientRect().top - 150;
      });
      await page.keyboard.press("Space");
      const original = letter
        .frameLocator("iframe")
        .getByText("Survey station 40 recorded the conditions beside the marsh.");
      await original.waitFor();
      const port = page.locator("[data-reading-scroll]");
      const visible = async (part: typeof plain) => {
        const [p, box] = await Promise.all([port.boundingBox(), part.boundingBox()]);
        return !!p && !!box && box.y >= p.y && box.y < p.y + p.height;
      };
      await expect.poll(() => visible(original)).toBe(true);
      await letter
        .getByRole("button", { name: "Show as text" })
        .evaluate((button: HTMLButtonElement) => button.focus({ preventScroll: true }));
      await page.keyboard.press("Space");
      await expect.poll(() => visible(plain)).toBe(true);
    } finally {
      await page.close();
    }
  },
);

it.each([1440, 390])(
  "offers image loading only when the displayed letter has an eligible picture at %i pixels",
  async (width) => {
    const device = width === 390 ? "phone" : "desktop";
    for (const fixture of ["tracker", "pictureless", "picture"]) {
      const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390 });
      try {
        const requests: string[] = [];
        await openRendering(page, `open=lt-log&rendering=${fixture}&device=${device}`, requests);
        await page.locator("[data-body-ready] .mb").first().waitFor();
        const design = page.getByRole("button", { name: "Show original" });
        if (await design.count()) await design.click();
        await page.frameLocator("iframe").getByText("Route notes", { exact: true }).waitFor();
        const show = page.getByRole("button", { name: "Show images" });
        if (fixture === "picture") {
          await show.click();
          await expect.poll(() => requests).toEqual(["/map.png"]);
        } else {
          expect(await show.count()).toBe(0);
          if (fixture === "tracker") await page.getByRole("button", { name: "Tracker blocked" }).waitFor();
          expect(requests).toEqual([]);
        }
      } finally {
        await page.close();
      }
    }
  },
);

it("retries the failed picture in the open letter without requesting the tracker", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const requests: string[] = [];
    let status = 503;
    await openRendering(page, "open=lt-log&rendering=picture", requests, () => status);
    const ready = page.getByRole("button", { name: /Show original|Show images/ });
    await ready.first().waitFor();
    const design = page.getByRole("button", { name: "Show original" });
    if (await design.count()) await design.click();
    await page.getByRole("button", { name: "Show images" }).click();
    await expect.poll(() => requests).toEqual(["/map.png"]);
    await expect
      .poll(() =>
        page
          .frameLocator("iframe")
          .getByAltText("Map")
          .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 0),
      )
      .toBe(true);
    status = 200;
    await page.getByRole("button", { name: "Retry images." }).click({ timeout: 4000 });
    await expect
      .poll(() =>
        page
          .frameLocator("iframe")
          .getByAltText("Map")
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBeGreaterThan(0);
    expect(requests).toEqual(["/map.png", "/map.png"]);
  } finally {
    await page.close();
  }
});

it.each(["Ohbox", "Search"])("walks original links from %s and Enter opens the warning", async (place) => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await openRendering(page, `open=lt-log&rendering=pictureless${place === "Search" ? "&search" : ""}`);
    if (place === "Search") await enterSearchHit(page, "Route notes", "lt-log");
    await page.locator("[data-body-ready] .mb").first().waitFor();
    const design = page.getByRole("button", { name: "Show original" });
    if (await design.count()) await design.click();
    const frame = page.frameLocator("iframe");
    await frame.getByText("Route notes", { exact: true }).click();
    const hasFocus = (link: string) =>
      frame
        .getByRole("link", { name: link })
        .evaluate((el) => el.ownerDocument.hasFocus() && el.ownerDocument.activeElement === el);
    await page.keyboard.press("Tab");
    await expect.poll(() => hasFocus("https://map.example/outward")).toBe(true);
    await page.keyboard.press("Tab");
    await expect.poll(() => hasFocus("https://map.example/return")).toBe(true);
    await page.keyboard.press("Shift+Tab");
    await expect.poll(() => hasFocus("https://map.example/outward")).toBe(true);
    const popup = page.waitForEvent("popup");
    await page.keyboard.press("Enter");
    const warning = await popup;
    await warning.getByText("https://paths.example/outward", { exact: true }).waitFor();
    await warning.keyboard.press("Tab");
    expect(await warning.getByRole("link").evaluate((el) => el.matches(":focus-visible"))).toBe(true);
  } finally {
    await page.close();
  }
});

it.each([1440, 390])("paginates the selected older letter in print at %i pixels", async (width) => {
  const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390 });
  try {
    await openRendering(page, `read=1&open=rd-a&device=${width === 390 ? "phone" : "desktop"}`);
    const square = page.getByRole("button", { name: /^Message 1 of 3/ });
    await square.click();
    await expect.poll(() => square.getAttribute("aria-current")).toBe("true");
    await page.emulateMedia({ media: "print" });
    const older = page.locator('[data-conv-id="rd-a"]');
    const first = older.getByText("Line 1 of the plan for the open studio.", { exact: true });
    const deep = older.getByText("Line 80 of the plan for the open studio.", { exact: true });
    expect(await first.boundingBox()).not.toBeNull();
    expect(await deep.boundingBox()).not.toBeNull();
    const scroll = page.locator("[data-reading-scroll]");
    expect(
      await scroll
        .evaluate((el) => ({
          height: el.clientHeight,
          content: el.scrollHeight,
        }))
        .then(({ height, content }) => content - height),
    ).toBeLessThanOrEqual(2);
    expect(await page.locator(".fr-list").isVisible()).toBe(false);
    expect(await page.locator('[data-conv-id="rd-c"]').isVisible()).toBe(false);
    const pdf = await page.pdf({ width: "210mm", height: "297mm" });
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loading = getDocument({ data: new Uint8Array(pdf), useSystemFonts: true });
    const document = await loading.promise;
    try {
      expect(document.numPages).toBeGreaterThan(1);
      const text = [];
      for (let n = 1; n <= document.numPages; n++) {
        const sheet = await document.getPage(n);
        text.push(
          (await sheet.getTextContent()).items.flatMap((item) => ("str" in item ? [item.str] : [])).join(" "),
        );
      }
      expect(text.join(" ")).toContain("Line 1 of the plan for the open studio.");
      expect(text.join(" ")).toContain("Line 80 of the plan for the open studio.");
      expect(text.join(" ")).not.toContain("Agreed, see you there.");
    } finally {
      await loading.destroy();
    }
  } finally {
    await page.close();
  }
});

it.each([1440, 390])("restores the explicit choice to load pixels at %i pixels", async (width) => {
  const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390 });
  try {
    const requests: string[] = [];
    await openRendering(
      page,
      `open=lt-log&rendering=tracker&allowPixels&device=${width === 390 ? "phone" : "desktop"}`,
      requests,
    );
    await page.locator("[data-body-ready] .mb").first().waitFor();
    const design = page.getByRole("button", { name: "Show original" });
    if (await design.count()) await design.click();
    await page.frameLocator("iframe").getByText("Route notes", { exact: true }).waitFor();
    expect(requests.length).toBe(0);
    await page.getByRole("button", { name: "Show images" }).click({ timeout: 2500 });
    await expect.poll(() => requests.length).toBe(1);
  } finally {
    await page.close();
  }
});

it.each([1440, 390])(
  "suppresses consent when the active transport refuses the candidate at %i pixels",
  async (width) => {
    const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390 });
    try {
      const requests: string[] = [];
      await openRendering(
        page,
        `open=lt-log&rendering=picture&refuseMap&device=${width === 390 ? "phone" : "desktop"}`,
        requests,
      );
      await page.locator("[data-body-ready] .mb").first().waitFor();
      const design = page.getByRole("button", { name: "Show original" });
      if (await design.count()) await design.click();
      await page.frameLocator("iframe").getByText("Route notes", { exact: true }).waitFor();
      expect(requests).toEqual([]);
      expect(await page.getByRole("button", { name: "Show images" }).count()).toBe(0);
    } finally {
      await page.close();
    }
  },
);

it.each([
  [1440, "sheet", ""],
  [390, "inline", "&inlinePicture"],
])("retries an eligible CSS illustration at %i pixels (%s)", async (width, _source, inlinePicture) => {
  const page = await browser!.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390 });
  try {
    const requests: string[] = [];
    let status = 503;
    await openRendering(
      page,
      `open=lt-log&rendering=css-picture&device=${width === 390 ? "phone" : "desktop"}${inlinePicture}`,
      requests,
      () => status,
    );
    const design = page.getByRole("button", { name: "Show original" });
    await page.locator("[data-body-ready] .mb").first().waitFor();
    if (await design.count()) await design.click();
    await page.frameLocator("iframe").getByText("Route notes", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Show images" }).click({ timeout: 2500 });
    await expect.poll(() => requests).toEqual(["/map.png"]);
    const panel = page.frameLocator("iframe").getByText("Map panel");
    expect(await panel.evaluate((element) => getComputedStyle(element).backgroundImage)).toBe("none");
    status = 200;
    await page.getByRole("button", { name: "Retry images." }).click({ timeout: 2500 });
    await expect
      .poll(() => panel.evaluate((element) => getComputedStyle(element).backgroundImage))
      .toContain("map.png");
    expect(requests).toEqual(["/map.png", "/map.png"]);
    expect(await page.getByRole("button", { name: "Retry images." }).count()).toBe(0);
  } finally {
    await page.close();
  }
});

for (const engine of [chromium, webkit])
  describe(engine.name(), () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await engine.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });
    for (const scheme of ["light", "dark"]) {
      it(`fits a wide newsletter on phones in ${scheme} and keeps links usable in its text alternative`, async () => {
        const page = await browser.newPage({ isMobile: true, hasTouch: true, reducedMotion: "reduce" });
        try {
          const requested: string[] = [];
          const query = `device=phone&open=lt-journal&lang=de&scheme=${scheme}&winter`;
          await page.setViewportSize({ width: 390, height: 844 });
          await openRendering(page, query, requested);
          const letter = page.locator('[data-conv-id="lt-journal"]');
          const frame = letter.locator("iframe");
          const last = frame.contentFrame().getByText("Wintertasse 85");
          await last.waitFor();
          for (const width of [390, 360, 412]) {
            await page.setViewportSize({ width, height: 844 });
            /* THE FIT PASS, WAITED FOR AS THE EVENT IT IS: the letter measures itself when its column
               moves, and the pass writes the new scale onto its root in one task; until that lands the
               table stands at the previous column's scale. So wait for the rewrite to leave the table
               within the column, then read the geometry once. A column that did not move writes
               nothing, and the fit from the load already stands. */
            await frame.evaluate(async (el: HTMLIFrameElement) => {
              const root = el.contentDocument!.documentElement;
              const fits = (): boolean => {
                const table = el.contentDocument!.querySelector("table table")!.getBoundingClientRect();
                return table.width > 0 && table.left >= -1 && table.right <= el.clientWidth + 1;
              };
              if (fits()) return;
              const rewritten = new Promise<void>((resolve) => {
                const observer = new MutationObserver(() => {
                  if (fits()) {
                    observer.disconnect();
                    resolve();
                  }
                });
                observer.observe(root, { attributes: true });
              });
              await rewritten;
            });
            expect(
              await frame.evaluate((el: HTMLIFrameElement) => {
                const table = el.contentDocument!.querySelector("table table")!.getBoundingClientRect();
                return table.width > 0 && table.left >= -1 && table.right <= el.clientWidth + 1;
              }),
              "the table stands within the column the letter fitted",
            ).toBe(true);
            expect(await letter.locator(".mb-note, .msg-plain").count()).toBe(0);
          }
          expect(requested).toEqual([]);
          await page.goto(`${ORIGIN}/?screen=reading&${query}=large`);
          await letter.locator(".mb-note").filter({ hasText: "weil das Layout zu groß ist" }).waitFor();
          const { link } = newsletter();
          const links = letter.locator("a.msg-link");
          expect(await links.allTextContents()).toEqual([
            "hier",
            "post.example…",
            "Keramik",
            "post.example…",
          ]);
          expect(await links.evaluateAll((nodes) => nodes.map((a) => a.getAttribute("href")))).toEqual([
            link,
            link + "&page=2",
            link + "&page=3",
            link + "&page=4",
          ]);
          expect(await letter.innerText()).not.toMatch(/\[hier\]|abcdef/);
        } finally {
          await page.close();
        }
      }, 60_000);
    }
    for (const lang of ["en", "de"]) {
      for (const width of [390, 900])
        it(`keeps the first words and the disclosure whole at ${width} in ${lang}`, async () => {
          const device = width === 390 ? "phone" : "fold";
          const page = await browser.newPage({
            viewport: { width, height: 960 },
            hasTouch: true,
            reducedMotion: "reduce",
          });
          try {
            await openReaderPage(page, `screen=reading&open=lt-order&device=${device}&lang=${lang}&all=1`);
            const head = page.locator("[data-read-column] .oh-messagehead").first();
            const row = head.locator(".oh-messagehead-to");
            await row.waitFor();
            await page.evaluate(() => document.fonts.ready);
            const names = row.locator(".oh-messagehead-person:not([data-details])");
            const expected = [lang === "en" ? "you" : "dich", "Jonas", "Nadja"];
            const visible = await names.allTextContents();
            expect(visible).toEqual(expected.slice(0, visible.length));
            expect(visible.length).toBeGreaterThanOrEqual(2);
            expect(
              await row.evaluate((el) => {
                const line = el.getBoundingClientRect();
                return [...el.querySelectorAll<HTMLElement>(".oh-messagehead-person")].every((person) => {
                  const box = person.getBoundingClientRect();
                  return (
                    box.width > 0 &&
                    box.left >= line.left - 1 &&
                    box.right <= line.right + 1 &&
                    person.scrollWidth <= person.clientWidth + 1
                  );
                });
              }),
            ).toBe(true);
            if (width === 390) {
              const shield = head.locator(".oh-blocked");
              await shield.waitFor();
              const icon = (await shield.boundingBox())!;
              expect(icon.x + icon.width).toBeLessThanOrEqual((await row.boundingBox())!.x);
            }
            if (width === 900) {
              const card = page.locator("[data-read-column] [data-reader-card]").first();
              const room = await page.locator(".fr-reading").boundingBox();
              expect((await card.boundingBox())!.width).toBeGreaterThanOrEqual(room!.width - 8);
            }
            await row.locator("[data-details]").tap();
            await head.locator(".oh-messagehead-lines").waitFor();
            expect(await row.innerText()).toContain("Nadja Lehner");

            await openReaderPage(
              page,
              `screen=reading&open=lt-order&device=${device}&lang=${lang}&manyRecipients`,
            );
            await row.waitFor();
            await page.evaluate(() => document.fonts.ready);
            const people = await names.allTextContents();
            expect(people).toEqual(["Robin", "Alex", "Nadja"].slice(0, people.length));
            expect(people.length).toBeGreaterThan(0);
            expect(await row.locator("[data-details]").innerText()).toBe(
              lang === "en" ? `and ${10 - people.length} others` : `und ${10 - people.length} weitere`,
            );
            expect(
              await names.evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth + 1)),
            ).toBe(true);
          } finally {
            await page.close();
          }
        }, 60000);
      it(`fills the unfolded News pane in ${lang}`, async () => {
        const page = await browser.newPage({
          viewport: { width: 900, height: 960 },
          hasTouch: true,
          reducedMotion: "reduce",
        });
        try {
          await openPlacesPage(page, `screen=news&device=fold&lang=${lang}`);
          const card = page.locator('[data-stream-window="news"] [data-stream-item]').first();
          await card.waitFor();
          const box = (await card.boundingBox())!;
          const pane = (await page.locator(".fr-reading").boundingBox())!;
          expect(box.x - pane.x).toBeLessThanOrEqual(4);
          expect(box.width).toBeGreaterThanOrEqual(pane.width - 8);
        } finally {
          await page.close();
        }
      }, 60000);
    }
  });
