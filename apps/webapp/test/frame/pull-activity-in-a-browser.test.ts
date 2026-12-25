import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, expect, it } from "vitest";

const require_ = createRequire(resolve("package.json"));
const { chromium, webkit } = require_("@playwright/test") as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof chromium.launch>>;
const origin = "https://app.ohmail.test";
let script: string;
let css: string;

/* Built while the file is read: the page's bundle is seconds of work on a busy host, and a hook has ten. */
{
  const { build } = await import("esbuild");
  const { outputFiles } = await build({
    entryPoints: ["apps/webapp/test/frame/pull-activity-page/entry.tsx"],
    outdir: "out",
    write: false,
    bundle: true,
    platform: "browser",
    conditions: ["ohmail-source"],
    jsx: "automatic",
    loader: { ".woff": "dataurl", ".woff2": "dataurl" },
    alias: { "next-intl": resolve("apps/webapp/test/editor-feel/intl-shim.mjs") },
    banner: { js: "window.process = window.process || { env: {} };" },
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  script = outputFiles.find(({ path }) => path.endsWith(".js"))!.text;
  css = outputFiles.find(({ path }) => path.endsWith(".css"))!.text;
  browser = await chromium.launch();
}
afterAll(async () => {
  await browser?.close();
});

it.each(["no-preference", "reduce"] as const)(
  "shows real background mail activity with reduced motion set to %s",
  async (reducedMotion) => {
    const page = await browser.newPage({
      reducedMotion,
      viewport: reducedMotion === "reduce" ? { width: 390, height: 844 } : undefined,
    });
    page.setDefaultTimeout(4000);
    let finishSync!: () => void;
    const inFlight = new Promise<void>((resolveSync) => {
      finishSync = resolveSync;
    });
    try {
      await page.route(origin + "/", (route) =>
        route.fulfill({ contentType: "text/html", body: '<html lang="en"><div id="app"></div></html>' }),
      );
      await page.route(origin + "/api/sync/**", (route) => route.fulfill({ status: 404 }));
      await page.route((url) => url.pathname === "/api/sync", async (route) => {
        await inFlight;
        await route.fulfill({
          json: {
            changes: { creates: [], updates: [], moves: [], deletes: [] },
            cursor: "7",
            hasMore: false,
            serverTime: new Date(Date.UTC(2026, 11, 9)).toISOString(),
          },
        });
      });
      await page.goto(origin);
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: script });

      const pull = page.getByRole("button", { name: "Pull new mail" });
      const animation = () =>
        pull.evaluate((element) => {
          const effect = element.getAnimations({ subtree: true })[0]?.effect;
          if (!(effect instanceof KeyframeEffect)) return undefined;
          const frames = effect.getKeyframes();
          return {
            turns: frames.some(({ transform }) => transform === "rotate(360deg)"),
            pulses: frames.some(({ opacity }) => opacity === "0.7"),
            loops: effect.getTiming().iterations === Infinity,
          };
        });
      expect(await animation()).toBeUndefined();
      const bounds = await pull.boundingBox();
      const label = await pull.textContent();

      const request = page.waitForRequest((req) => new URL(req.url()).pathname === "/api/sync");
      await page.evaluate(() => window.dispatchEvent(new Event("sync-mail")));
      await request;
      await expect.poll(animation).toEqual({
        turns: reducedMotion === "no-preference",
        pulses: reducedMotion === "reduce",
        loops: true,
      });
      expect(await pull.getAttribute("aria-busy")).toBeNull();
      expect(await pull.textContent()).toBe(label);
      expect(await pull.boundingBox()).toEqual(bounds);

      finishSync();
      await expect.poll(animation).toBeUndefined();
    } finally {
      finishSync();
      await page.close();
    }
  },
);

for (const engine of [chromium, webkit]) {
  it.each(["en", "de"])(
    engine.name() + " pulls once directly from the rail and keeps activity separate in %s",
    async (lang) => {
      const de = lang === "de";
      const driver = engine === chromium ? browser : await engine.launch();
      const page = await driver.newPage({ viewport: { width: 1280, height: 800 } });
      page.setDefaultTimeout(5000);
      let requests = 0;
      let finish!: () => void;
      const waiting = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const stamp = new Date().toISOString();
      const arrival = {
        type: "message",
        op: "create",
        id: "fresh",
        seq: 8,
        updatedAt: stamp,
        entity: { id: "fresh", mailboxId: "work", folder: "INBOX", updatedAt: stamp },
      };
      try {
        await page.route(origin + "/?*", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: `<html lang="${lang}"><body class="oh-root"><div id="app" style="width:200px"></div></body></html>`,
          }),
        );
        await page.route(origin + "/api/sync/**", (route) => route.fulfill({ status: 404 }));
        await page.route(origin + "/api/sync/pull", async (route) => {
          requests++;
          await waiting;
          await route.fulfill({ json: { mailboxes: [{ id: "work", requestedAt: stamp }] } });
        });
        await page.route(
          (url) => url.pathname === "/api/sync",
          (route) =>
            route.fulfill({
              json: {
                changes: { creates: requests === 2 ? [arrival] : [], updates: [], moves: [], deletes: [] },
                cursor: requests === 2 ? "8" : "7",
                hasMore: false,
                serverTime: stamp,
              },
            }),
        );
        const open = async (mode: string) => {
          await page.goto(origin + "/?" + mode);
          await page.addStyleTag({ content: css });
          await page.addScriptTag({ content: script });
        };
        await open("ready");
        const name = de ? "Neue Mails abrufen" : "Pull new mail";
        const pull = page.getByRole("button", { name, exact: true });
        const details = page.getByRole("button", { name: de ? "Synchronisierung" : "Sync activity" });
        const card = page.getByRole("dialog");
        const status = page.getByRole("status");
        await status.waitFor({ state: "attached" });
        expect(await status.count()).toBe(1);
        expect(await status.textContent()).toBe("");
        await pull.click();
        expect(await card.count()).toBe(0);
        await expect.poll(() => requests).toBe(1);
        expect(await pull.getAttribute("aria-busy")).toBe("true");
        expect(await pull.getAttribute("aria-keyshortcuts")).toBe("p");
        expect(await pull.innerText()).toBe(de ? "Prüfe Mails" : "Checking");
        expect(await status.textContent()).toBe(de ? "Wird geprüft…" : "Checking…");
        expect(await pull.getAttribute("data-tip")).toBe(await status.textContent());
        expect(
          await pull
            .locator(".oh-railentry-sign")
            .evaluate((el) => getComputedStyle(el).animationIterationCount),
        ).toBe("infinite");
        await pull.click();
        finish();
        await expect
          .poll(() => pull.innerText(), { timeout: 7000 })
          .toBe(de ? "Auf dem neuesten Stand" : "Up to date");
        expect(await status.textContent()).toBe(await pull.innerText());
        expect(requests).toBe(1);
        await details.click();
        await card.waitFor();
        expect(await card.locator(".sync-name").textContent()).toBe(["work", "mail.example"].join("@"));
        expect(await card.locator(".sync-kind").textContent()).toBe("Live");
        await page.keyboard.press("p");
        await card.waitFor({ state: "hidden" });
        await expect
          .poll(() => pull.innerText(), { timeout: 7000 })
          .toBe(de ? "1 neue Mail" : "1 new message");
        expect(requests).toBe(2);
        expect(await status.textContent()).toBe(await pull.innerText());
        await open("loading");
        await expect.poll(() => pull.getAttribute("data-tip")).toContain("40%");
        expect(await pull.innerText()).toBe(de ? "12.400 von 31.000" : "12,400 of 31,000");
        expect(await status.textContent()).toBe("");
        await details.focus();
        await page.keyboard.press("Enter");
        await card.waitFor();
        expect(await card.innerText()).toContain(de ? "12.400 von 31.000" : "12,400 of 31,000");
        expect(await card.locator(".sync-name").textContent()).toBe(["work", "mail.example"].join("@"));
        await page.keyboard.press("Escape");
        await card.waitFor({ state: "hidden" });
        expect(await details.evaluate((el) => document.activeElement === el)).toBe(true);
        expect(requests).toBe(2);
      } finally {
        finish();
        await page.close();
        if (driver !== browser) await driver.close();
      }
    },
    20000,
  );
}

it.each(["en", "de"])(
  "distinguishes a pause, a slow peer and a failed mailbox on the live rail in %s",
  async (lang) => {
    const de = lang === "de";
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const stamp = new Date().toISOString();
    const work = { id: "work", requestedAt: stamp };
    let requests = 0;
    try {
      await page.route(origin + "/?*", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<html lang="${lang}"><body class="oh-root"><div id="app"></div></body></html>`,
        }),
      );
      await page.route(origin + "/api/sync/pull", (route) => {
        requests++;
        return route.fulfill({
          json: {
            mailboxes: requests === 2 ? [work, { ...work, id: "home" }] : [work],
            fetching: { behind: requests === 1, since: null },
          },
        });
      });
      await page.route(
        (url) => url.pathname === "/api/sync",
        (route) =>
          route.fulfill({
            json: {
              changes: { creates: [], updates: [], moves: [], deletes: [] },
              cursor: "7",
              hasMore: false,
              serverTime: stamp,
            },
          }),
      );
      const pull = page.getByRole("button", { name: de ? "Neue Mails abrufen" : "Pull new mail", exact: true });
      const live = page.getByRole("status");
      const check = async (mode: string, answer: string) => {
        await page.goto(origin + "/?" + mode);
        await page.addStyleTag({ content: css });
        await page.addScriptTag({ content: script });
        await pull.click();
        if (mode === "slow") {
          await expect.poll(() => live.textContent()).toBe(de ? "Prüfe 2 Postfächer…" : "Checking 2 mailboxes…");
        }
        await expect.poll(() => pull.innerText(), { timeout: 7000 }).toBe(answer);
        expect(await live.textContent()).toBe(answer);
        expect(await page.getByRole("dialog").count()).toBe(0);
      };
      await check("ready", de ? "Gerade nicht, die Prüfung läuft automatisch weiter" : "Not now, checking resumes by itself");
      /* The mailbox a check waits for is named by its address, whole — the fixture's second mailbox
         carries the first one's address, as the roster hands it. */
      await check("slow", de ? "Warte auf work@mail.example" : "Waiting for work@mail.example");
      const details = page.getByRole("button", { name: de ? "Synchronisierung" : "Sync activity" });
      await details.click();
      const pending = page.getByRole("dialog");
      expect(await pending.innerText()).toContain(de ? "Warte auf work@mail.example" : "Waiting for work@mail.example");
      expect(await pending.locator(".sync-entry").first().innerText()).toContain("Live");
      expect(await pending.locator(".sync-entry").last().innerText()).toContain(de ? "Noch nicht geprüft" : "Not checked yet");
      await check("failed", de ? "Prüfung für work@mail.example fehlgeschlagen" : "Couldn’t check work@mail.example");
      expect(requests).toBe(3);
      await check("offline", de ? "Prüfung für work@mail.example fehlgeschlagen" : "Couldn’t check work@mail.example");
      await page.getByRole("button", { name: de ? "Synchronisierung" : "Sync activity" }).click();
      const card = page.getByRole("dialog");
      await card.waitFor();
      const boxes = card.getByRole("menuitem", { name: de ? "Postfächer" : "Mailboxes" });
      expect(await boxes.count()).toBe(1);
      await boxes.click();
      expect(await page.title()).toBe("mailboxes/work");
      expect(requests).toBe(4);
    } finally {
      await page.close();
    }
  },
  25000,
);

for (const engine of [chromium, webkit]) {
  it.each([
    ["steady", 1280, "en"],
    ["steady", 1280, "de"],
    ["steady", 390, "de"],
    ["auth", 1280, "en"],
    ["skew", 1280, "en"],
    ["disconnected", 1280, "en"],
    ["behind", 390, "de"],
    ["server", 1280, "de"],
    ["auth", 360, "de"],
    ["steady", 390, "en"],
    ["loading", 1280, "en"],
    ["loading", 412, "de"],
  ] as const)(engine.name() + " opens %s sync details at %i in %s", async (mode, width, lang) => {
    const driver = engine === chromium ? browser : await engine.launch();
    const page = await driver.newPage({ viewport: { width, height: 800 } });
    const phone = width < 600;
    const de = lang === "de";
    page.setDefaultTimeout(3000);
    try {
      await page.route("https://app.ohmail.test/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<html lang="${lang}" data-touch="${phone ? 1 : 0}" data-device="${phone ? "phone" : "desktop"}"
          data-scheme="${de ? "dark" : "light"}"><body class="oh-root"><div id="app" style="width:200px"></div></body></html>`,
        }),
      );
      await page.goto("https://app.ohmail.test/?" + mode);
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: script });
      if (mode === "disconnected") await page.context().setOffline(true);
      const trigger = page.locator(".oh-sync-rail .oh-railentry");
      await page.getByRole("button", { name: de ? "Synchronisierung" : "Sync activity" }).click();
      const card = page.getByRole("dialog");
      await card.waitFor();
      expect(await card.evaluate((el) => el.hasAttribute("data-sheet"))).toBe(phone);
      const entries = card.locator(".sync-entry");
      if (mode === "loading") {
        expect(await card.textContent()).toContain(de ? "12.400 von 31.000" : "12,400 of 31,000");
        expect(await card.textContent()).toContain("40%");
        if (!phone) {
          expect(await trigger.getAttribute("data-tip")).toContain("40%");
          expect(await trigger.innerText()).toBe(de ? "12.400 von 31.000" : "12,400 of 31,000");
          expect(await trigger.locator(".oh-sync-fill").evaluate((el) => el.style.transform)).toBe("scaleX(0.4)");
        }
      } else if (mode === "disconnected" || mode === "behind") {
        const offline = mode === "disconnected";
        expect(await card.getByText(offline ? "Offline" : "Mailabruf verzögert", { exact: true }).count()).toBe(1);
        expect(await entries.getByText(offline ? "Checked just now" : "Gerade geprüft").count()).toBe(offline ? 8 : 7);
        if (!offline) expect(await entries.getByText("Noch nicht geprüft").count()).toBe(1);
        expect(await entries.getByRole("button").count()).toBe(0);
        expect(await entries.getByText("Live").count()).toBe(0);
      } else if (mode === "server") {
        expect(await trigger.innerText()).toBe("1 von 8 unerreichbar");
        const measure = () => trigger.evaluate(el => {
          const style = getComputedStyle(el);
          return [style.fontSize, style.paddingInline, style.columnGap];
        });
        const approved = await measure();
        const description = await trigger.getAttribute("aria-describedby");
        expect(description).toBeTruthy();
        await trigger.evaluate(el => el.removeAttribute("aria-describedby"));
        expect(await measure()).toEqual(approved);
        await trigger.evaluate((el, id) => el.setAttribute("aria-describedby", id!), description);
        expect(await trigger.locator(".oh-sync-problem").evaluate(el => getComputedStyle(el).position)).toBe("static");
        const label = trigger.locator(".oh-railentry-name");
        expect(await label.evaluate(el => [getComputedStyle(el).whiteSpace, getComputedStyle(el).textOverflow])).toEqual(["nowrap", "ellipsis"]);
        await page.locator("#app").evaluate(el => el.style.width = "320px");
        expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.locator("#app").evaluate(el => el.style.width = "200px");
      } else if (mode === "auth") {
        if (!phone) expect(await trigger.innerText()).toBe("1 needs sign-in");
        expect(await entries.first().textContent()).toContain(
          ["box6", "mail.example"].join("@") + (de ? "Wartet auf Anmeldung" : "Waiting for sign-in"),
        );
        expect(
          await entries
            .first()
            .getByRole("button", { name: de ? "Anmelden" : "Sign in", exact: true })
            .isVisible(),
        ).toBe(true);
        expect(await entries.count()).toBe(8);
      } else {
        expect(await entries.allTextContents()).toEqual(
          Array.from({ length: 8 }, (_, i) => [i === 3 ? "projects-and-international-cooperations" : "box" + i, "mail.example"].join("@") + "Live"),
        );
        if (!phone) expect(await trigger.innerText()).toBe(de ? "Aktuell" : "Up to date");
        expect(await entries.nth(3).locator(".sync-name").evaluate((el) =>
          el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"
        )).toBe(true);
      }
      expect(await entries.locator(".sync-name").evaluateAll((names) =>
        names.length > 0 && names.every(el => el.textContent === el.getAttribute("title") && el.textContent?.includes("@"))
      )).toBe(true);
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await card.getByRole("menuitem").textContent()).toContain(
        de ? "Neue Mails abrufen" : "Pull new mail",
      );
      const more = card.getByRole("link", { name: de ? "Mehr Infos" : "More info" });
      await more.click();
      expect(await page.title()).toBe("settings/mailboxes");
      expect(await card.count()).toBe(0);
    } finally {
      await page.close();
      if (driver !== browser) await driver.close();
    }
  });
}

it.each(["en", "de"])("shows each manual check as it finishes in %s", async (lang) => {
  const page = await browser.newPage();
  const de = lang === "de";
  try {
    await page.route(origin + "/?manual", (route) => route.fulfill({
      contentType: "text/html",
      body: `<html lang="${lang}"><body class="oh-root"><div id="app" style="width:200px"></div></body></html>`,
    }));
    await page.route(origin + "/api/sync/pull", (route) => route.fulfill({
      json: { mailboxes: ["work", "home", "away", "retry"].map(id => ({id, requestedAt: new Date().toISOString()})) },
    }));
    await page.route((url) => url.pathname === "/api/sync", (route) => route.fulfill({
      json: { changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "7", hasMore: false, serverTime: new Date().toISOString() },
    }));
    await page.goto(origin + "/?manual");
    await page.addStyleTag({content:css});
    await page.addScriptTag({content:script});
    await page.locator(".oh-sync-rail .oh-railentry").click();
    await page.locator(".oh-sync-rail > .oh-button").click();
    const rows = page.locator(".sync-entry");
    const checking = rows.getByText(de ? "Wird geprüft…" : "Checking…", {exact:true});
    const checked = rows.getByText(de ? "Gerade geprüft" : "Checked just now", {exact:true});
    await expect.poll(() => checking.count(), {timeout:1500}).toBe(4);
    await expect.poll(() => checked.count(), {timeout:3500}).toBe(1);
    expect(await checking.count()).toBe(1);
    const rail = page.locator(".oh-sync-rail");
    const label = rail.locator(".oh-railentry-name");
    expect(await label.innerText()).toBe(de ? "Prüfe Mails" : "Checking");
    expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const progress = de ? "Prüfe ein Postfach…" : "Checking one mailbox…";
    expect(await rail.locator(".oh-railentry").getAttribute("data-tip")).toContain(progress);
    expect(await page.locator(".sync-feedback").innerText()).toBe(progress);
    expect(await rail.locator(".oh-railentry[data-pull-active]").count()).toBe(1);
    expect.soft(await rail.locator(".oh-activity-line").count()).toBe(1);
    expect.soft(await rail.locator(".oh-sync-problem").count()).toBe(1);
    expect(await rows.getByRole("button", {name:de ? "Anmelden" : "Sign in"}).isVisible()).toBe(true);
    expect(await rows.getByRole("button", {name:de ? "Erneut versuchen" : "Try again"}).isEnabled()).toBe(true);
    await expect.poll(() => checked.count(), {timeout:3500}).toBe(2);
    expect(await checking.count()).toBe(0);
    const feedback = page.locator(".sync-feedback");
    /* The feedback line stays one line: it clips what does not fit — the grammar the card's long
       mailbox name is proven to clip under above — and its title carries the whole sentence,
       however the mailbox it names is spelled. The name today is the address, whole. */
    expect(await feedback.evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.whiteSpace, style.overflow, style.textOverflow];
    })).toEqual(["nowrap", "hidden", "ellipsis"]);
    expect(await feedback.getAttribute("title")).toBe(await feedback.textContent());
    const warning = rows.locator(".sync-warning").first();
    await warning.focus();
    expect(await warning.locator(".sync-reason").evaluate(el => {
      const box = el.getBoundingClientRect();
      return document.elementFromPoint(box.right - 20, box.y + box.height / 2) === el;
    })).toBe(true);
    await warning.blur();
    const retry = page.waitForRequest(origin + "/api/sync/pull", {timeout:2500});
    await rows.getByRole("button", {name:de ? "Erneut versuchen" : "Try again"}).click();
    expect((await retry).method()).toBe("POST");
  } finally {
    await page.close();
  }
}, 15000);

it.each(["en", "de"])("keeps the rail and card pull on one line across widths in %s", async (lang) => {
  const page = await browser.newPage();
  try {
    await page.route(origin + "/?ready", (route) => route.fulfill({
      contentType: "text/html",
      body: `<html lang="${lang}"><body class="oh-root"><div id="app" style="width:200px"></div></body></html>`,
    }));
    for (const width of [1024,1280,1440,900,390]) {
      await page.setViewportSize({width,height:800});
      await page.goto(origin + "/?ready");
      await page.addStyleTag({content:css});
      await page.addScriptTag({content:script});
      await page.getByRole("button", {name: lang === "de" ? "Synchronisierung" : "Sync activity"}).click();
      await page.locator(".sync-footer").waitFor();
      const styles = await page.locator(".oh-sync-rail .oh-railentry-name, .sync-pull .oh-menu-word, .sync-kind").evaluateAll(nodes => nodes.map(node => {
        const style = getComputedStyle(node);
        return style.whiteSpace === "nowrap" && (node.scrollWidth <= node.clientWidth || style.textOverflow === "ellipsis");
      }));
      expect(styles).toEqual(Array(width < 600 ? 2 : 3).fill(true));
      expect(await page.locator(".sync-footer").evaluate(el => getComputedStyle(el).flexWrap)).toBe("nowrap");
    }
  } finally {
    await page.close();
  }
}, 20000);

it("offers retry at the pull deadline and replaces it with late results", async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  try {
    await page.route(origin + "/?late", (route) => route.fulfill({
      contentType: "text/html",
      body: '<html lang="en"><body class="oh-root"><div id="app" style="width:200px"></div></body></html>',
    }));
    await page.route(origin + "/api/sync/pull", (route) => route.fulfill({
      json: { mailboxes: ["work", "home"].map(id => ({id, requestedAt: new Date().toISOString()})) },
    }));
    await page.route((url) => url.pathname === "/api/sync", (route) => route.fulfill({
      json: { changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "7", hasMore: false, serverTime: new Date().toISOString() },
    }));
    await page.goto(origin + "/?late");
    await page.addStyleTag({content:css});
    await page.addScriptTag({content:script});
    const rail = page.locator(".oh-sync-rail .oh-railentry-name");
    await rail.click();
    await page.locator(".oh-sync-rail > .oh-button").click();
    await expect.poll(() => rail.innerText(), {timeout:7000}).toBe("Checking continues");
    expect(await rail.evaluate(el => getComputedStyle(el).whiteSpace)).toBe("nowrap");
    const rows = page.locator(".sync-entry");
    expect(await rows.getByText("Checking…", {exact:true}).count()).toBe(0);
    expect(await rows.getByText("Not checked yet", {exact:true}).count()).toBe(2);
    expect(await rows.getByRole("button", {name:"Try again"}).count()).toBe(2);
    await page.evaluate(() => window.dispatchEvent(new Event("finish-checks")));
    await expect.poll(() => rows.getByText("Checked just now", {exact:true}).count(), {timeout:7000}).toBe(2);
    expect(await rows.getByRole("button", {name:"Try again"}).count()).toBe(0);
  } finally {
    await page.close();
  }
}, 18000);

it.each([390, 1024])("keeps checks visible when pulling from the card at %i", async (width) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  try {
    await page.route(origin + "/?ready", (route) => route.fulfill({
      contentType: "text/html",
      body: '<html lang="en"><body class="oh-root"><div id="app" style="width:200px"></div></body></html>',
    }));
    await page.route(origin + "/api/sync/pull", (route) => route.fulfill({
      json: { mailboxes: [{ id: "work", requestedAt: new Date().toISOString() }] },
    }));
    await page.route((url) => url.pathname === "/api/sync", (route) => route.fulfill({ status: 503 }));
    await page.goto(origin + "/?ready");
    await page.addStyleTag({content:css});
    await page.addScriptTag({content:script});
    await page.getByRole("button", { name: "Sync activity" }).click();
    await page.locator(".sync-footer .sync-pull").click();
    await expect.poll(() => page.locator(".sync-entry").getByText("Checking…").count()).toBe(1);
    expect(await page.locator(".sync-footer .sync-pull").isDisabled()).toBe(true);
  } finally {
    await page.close();
  }
});

async function expectDashedTrack(area: import("@playwright/test").Locator) {
  const track = area.locator(".oh-sync-track .oh-activity-line");
  expect(await track.count()).toBe(1);
  const style = await track.evaluate(el => {
    const segment = getComputedStyle(el, "::before");
    return {
      width: parseFloat(segment.width),
      track: el.getBoundingClientRect().width,
      transform: segment.transform,
      background: segment.backgroundImage,
      animation: segment.animationName,
    };
  });
  expect.soft(style.width).toBeCloseTo(style.track, 2);
  expect.soft(style.transform).toBe("none");
  expect.soft(style.background).toContain("repeating-linear-gradient");
  expect.soft(style.animation).toBe("none");
}

it.each(["en", "de"])("keeps sync indicators inline and uses only measured counts in %s", async lang => {
  const page = await browser.newPage();
  const de = lang === "de";
  page.setDefaultTimeout(3000);
  try {
    await page.route(origin + "/?*", route => route.fulfill({
      contentType:"text/html",
      body: `<html lang="${lang}"><body class="oh-root"><div id="app" style="width:200px"></div></body></html>`,
    }));
    for (const width of [1024,1280,1440,900,390]) {
      await page.setViewportSize({width,height:840});
      for(const mode of ["download","unknown","ready","auth","checking","done"]) {
        await page.goto(origin + "/?" + mode);
        await page.evaluate(phone => {
          document.documentElement.dataset.device = phone ? "phone" : "desktop";
          document.documentElement.dataset.touch = phone ? "1" : "0";
        },width===390);
        await page.addStyleTag({content:css});
        await page.addScriptTag({content:script});
        const pull = page.locator(".oh-railentry");
        await page.getByRole("button",{name:de?"Synchronisierung":"Sync activity"}).click();
        await page.locator(".sync-entry").first().waitFor();
        const line = page.locator(".sync-entry").first();
        const rail = pull.locator(".oh-railentry-name");
        if(mode==="download" || mode==="unknown") {
          const measured = mode==="download";
          const pair = de?"138 von 326":"138 of 326";
          for(const container of [pull,line]) {
            const track = container.locator(".oh-sync-meter, .oh-activity-line");
            expect(await track.count()).toBe(1);
            expect(await track.isVisible()).toBe(true);
            expect((await container.innerText()).includes(pair)).toBe(measured);
            const fill = track.locator(".oh-sync-fill");
            expect(await fill.count()).toBe(measured?1:0);
            if(measured) expect.soft(await fill.evaluate(el => new DOMMatrix(el.style.transform).a)).toBeCloseTo(138 / 326, 6);
            else expect(await track.evaluate(el=>getComputedStyle(el,"::before").animationName)).not.toBe("none");
          }
          const hint = de ? "Mails werden geladen" : "Loading mail";
          expect.soft(await pull.evaluate(el => {
            const id = el.getAttribute("aria-describedby");
            return id && document.getElementById(id)?.textContent;
          })).toBe(measured ? hint + " · " + pair + " · 42%" : hint);
          expect(await page.getByRole("status").textContent()).toBe("");
          expect(await page.locator(".sync-live").count()).toBe(1);
          expect(await page.locator(".sync-elapsed").innerText()).toBe(de?"2 Min.":"2 min");
          await page.emulateMedia({reducedMotion:"reduce"});
          await page.waitForTimeout(100);
          for(const area of [pull,page.locator(".sync-details")]) {
            expect(await area.evaluate(el=>el.getAnimations({subtree:true}).filter(a=>a.playState==="running").length)).toBe(0);
          }
          if (!measured) {
            for (const area of [pull, line]) await expectDashedTrack(area);
          }
          await page.emulateMedia({reducedMotion:"no-preference"});
          await page.evaluate(() => document.documentElement.dataset.rm = "1");
          for (const area of [pull, line]) {
            if (!measured) await expectDashedTrack(area);
            else expect(await area.locator(".oh-sync-fill").evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0s");
          }
        }
        if(mode==="checking") {
          expect(await pull.locator(".oh-activity-line").count()).toBe(1);
          expect(await line.locator(".sync-checking").count()).toBe(1);
          await page.emulateMedia({reducedMotion:"reduce"});
          await page.waitForTimeout(100);
          for (const area of [pull,line]) expect(await area.evaluate(el=>el.getAnimations({subtree:true}).length)).toBe(0);
          await expectDashedTrack(pull);
          await page.emulateMedia({reducedMotion:"no-preference"});
          await page.evaluate(() => document.documentElement.dataset.rm = "1");
          await expectDashedTrack(pull);
          expect.soft(await rail.innerText()).toBe(de ? "Prüfe Mails" : "Checking");
          expect.soft(await rail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        }
        if(mode==="done") {
          expect(await pull.locator(".oh-sync-tick").count()).toBe(1);
          expect(await pull.innerText()).toBe(de?"Auf dem neuesten Stand":"Up to date");
        }
        if(mode==="auth") {
          expect(await line.locator(".sync-issue .oh-icon").count()).toBe(1);
          expect(await line.getByRole("button").count()).toBe(1);
        }
        expect(await rail.evaluate(el=>getComputedStyle(el).whiteSpace)).toBe("nowrap");
        expect(await page.locator(".sync-entry, .oh-railentry").evaluateAll(items=>items.every(el=>{
          const box = el.getBoundingClientRect();
          return el.scrollWidth<=el.clientWidth && [...el.querySelectorAll(".sync-name, .oh-railentry-name, .oh-sync-meter, .oh-activity-line, .oh-icon, .sync-elapsed")].every(part=>{
            const rect = part.getBoundingClientRect();
            return Math.abs(rect.y+rect.height/2-box.y-box.height/2)<2;
          });
        }))).toBe(true);
      }
    }
  } finally { await page.close(); }
},45000);

it.each(["confirmed", "download", "server"])("keeps phone sync details available during %s", async mode => {
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(2500);
  try {
    await page.route(origin + "/?*", route => route.fulfill({
      contentType:"text/html",
      body:'<html lang="en" data-device="phone" data-touch="1"><body class="oh-root"><div id="app"></div></body></html>',
    }));
    await page.goto(origin + "/?" + mode);
    await page.addStyleTag({content:css});
    await page.addScriptTag({content:script});
    const trigger = page.getByRole("button",{name:"Sync activity"});
    await trigger.waitFor();
    if (mode==="download") {
      const rail = await page.locator(".oh-sync-phone").boundingBox();
      const field = await page.getByRole("searchbox").boundingBox();
      expect(field!.y).toBeGreaterThanOrEqual(rail!.y+rail!.height);
      expect(field!.width).toBeGreaterThan(300);
      expect(rail!.width).toBeGreaterThan(300);
    }
    await trigger.click();
    const entry=page.locator(".sync-entry").first();
    await entry.waitFor();
    if(mode==="server"){
      await entry.locator(".sync-issue .oh-icon").click();
      const reason=entry.getByText("Can’t reach the server: timed out",{exact:true});
      expect(await reason.evaluate(el=>el.getBoundingClientRect().width)).toBeGreaterThan(100);
      expect(await entry.getByRole("button",{name:"Try again"}).isVisible()).toBe(true);
    } else {
      expect(await entry.locator(".oh-sync-fill").count()).toBe(1);
      expect(await entry.innerText()).toContain("138 of 326");
    }
  } finally {await page.close();}
});

it("fits grouped German counts in the narrow sidebar", async () => {
  const page = await browser.newPage({viewport:{width:1024,height:800}});
  try {
    await page.route(origin+"/?loading",route=>route.fulfill({
      contentType:"text/html",
      body:'<html lang="de" data-device="desktop"><body class="oh-root"><div style="width:200px" id="app"></div></body></html>',
    }));
    await page.goto(origin+"/?loading");
    await page.addStyleTag({content:css});
    await page.addScriptTag({content:script});
    const label = page.locator(".oh-railentry-name");
    await expect.poll(()=>label.innerText()).toBe("12.400 von 31.000");
    await page.evaluate(()=>document.fonts.ready);
    expect(await label.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    expect((await page.locator(".oh-sync-meter").boundingBox())!.width).toBeGreaterThanOrEqual(12);
  } finally {await page.close();}
});

async function repeatPage(mode: string, width: number) {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  page.setDefaultTimeout(3000);
  await page.route(origin + "/?*", route => route.fulfill({
    contentType: "text/html",
    body: '<html lang="en"><body class="oh-root"><div id="app" style="width:200px"></div></body></html>',
  }));
  await page.route(url => url.pathname === "/api/sync", route => route.fulfill({
    json: { changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "7", hasMore: false, serverTime: new Date().toISOString() },
  }));
  await page.goto(origin + "/?" + mode);
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: script });
  await page.getByRole("button", { name: "Sync activity" }).click();
  await page.locator(".sync-entry").first().waitFor();
  return page;
}

it("keeps unanswered checks neutral and at the same height after repeated pulls", async () => {
  const page = await repeatPage("steady", 390);
  try {
    let posts = 0;
    await page.route(origin + "/api/sync/pull", route => {
      posts++;
      return route.fulfill({
        json: { mailboxes: Array.from({ length: 8 }, (_, i) => ({ id: String(i), requestedAt: new Date().toISOString() })) },
      });
    });
    const rows = page.locator(".sync-entry");
    const pull = page.locator(".sync-pull");
    await pull.click();
    await expect.poll(() => rows.locator(".sync-checking").count()).toBe(8);
    const height = await rows.first().evaluate(row => getComputedStyle(row).height);
    await pull.evaluate(el => { for (let i = 0; i < 5; i++) (el as HTMLElement).click(); });
    await expect.poll(() => page.locator(".sync-feedback").innerText(), { timeout: 7000 }).toBe("Checking continues");
    expect(posts).toBe(1);
    expect(await rows.getByText("Not checked yet", { exact: true }).count()).toBe(8);
    expect(await rows.getByRole("button", { name: "Try again" }).count()).toBe(8);
    expect.soft(await rows.locator(".sync-warning, .sync-issue, .sync-checking").count()).toBe(0);
    expect(await rows.evaluateAll((all, h) => all.every(row => getComputedStyle(row).height === h && row.scrollWidth <= row.clientWidth), height)).toBe(true);
  } finally {
    await page.close();
  }
}, 12000);

it("keeps one compact action for an actual sign-in problem", async () => {
  const page = await repeatPage("auth", 1280);
  try {
    const rows = page.locator(".sync-entry");
    const signIn = rows.getByRole("button", { name: "Sign in" });
    expect(await rows.locator(".sync-warning").count()).toBe(1);
    expect(await rows.getByRole("button").count()).toBe(1);
    expect(await signIn.evaluate(el => {
      const style = getComputedStyle(el);
      return style.fontSize === getComputedStyle(el.closest(".sync-entry")!).fontSize && style.backgroundColor === "rgba(0, 0, 0, 0)";
    })).toBe(true);
    const heights = await rows.evaluateAll(all => all.map(row => getComputedStyle(row).height));
    expect(heights).toEqual(Array(8).fill(heights[0]));
  } finally {
    await page.close();
  }
});

it("keeps the rate limit off the rail and ignores further presses during the wait", async () => {
  const page = await repeatPage("steady", 1280);
  try {
    let posts = 0;
    await page.route(origin + "/api/sync/pull", route => {
      posts++;
      return route.fulfill({ status: 429, headers: { "Retry-After": "10" } });
    });
    const pull = page.locator(".sync-pull");
    await pull.click();
    await expect.poll(() => posts).toBe(1);
    await expect.poll(() => pull.isEnabled()).toBe(true);
    expect.soft(await page.getByRole("status").textContent()).toBe("");
    expect.soft(await page.locator(".sync-feedback, .sync-warning").count()).toBe(0);
    await pull.click();
    await page.keyboard.press("p");
    await page.waitForTimeout(150);
    expect(posts).toBe(1);
  } finally {
    await page.close();
  }
});

it("stays offline through repeated presses and checks again on reconnection", async () => {
  const page = await repeatPage("steady", 1280);
  try {
    let posts = 0;
    await page.route(origin + "/api/sync/pull", route => {
      posts++;
      return route.fulfill({ status: 202, json: { mailboxes: [] } });
    });
    const pull = page.locator(".sync-pull");
    const rail = page.locator(".oh-sync-rail .oh-railentry-name");
    await page.context().setOffline(true);
    await expect.poll(() => rail.innerText()).toBe("Offline");
    await pull.click();
    await page.waitForTimeout(100);
    expect.soft(await rail.innerText()).toBe("Offline");
    expect.soft(posts).toBe(0);
    await page.context().setOffline(false);
    await pull.click();
    await expect.poll(() => posts).toBe(1);
  } finally {
    await page.close();
  }
});

it("holds the result of a failed mailbox through repeated presses inside the retry gap", async () => {
  const page = await repeatPage("auth", 1280);
  try {
    let posts = 0;
    await page.route(origin + "/api/sync/pull", route => {
      posts++;
      return route.fulfill({
        json: { mailboxes: Array.from({ length: 8 }, (_, i) => ({ id: String(i), requestedAt: new Date(0).toISOString() })) },
      });
    });
    const pull = page.locator(".sync-pull");
    await pull.click();
    /* The failed mailbox is named by its address, whole: the roster's box 6 lives at box6@mail.example. */
    await expect.poll(() => page.locator(".sync-feedback").innerText(), { timeout: 4000 }).toBe("Couldn’t check box6@mail.example");
    await pull.click();
    await page.waitForTimeout(100);
    expect(posts).toBe(1);
    expect(await page.locator(".sync-feedback").innerText()).toBe("Couldn’t check box6@mail.example");
    expect(await page.locator(".sync-checking").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 8000);
