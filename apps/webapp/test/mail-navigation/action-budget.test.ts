import { chromium, type Browser, type Locator } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { measurePress, measureScroll, type Match } from "../../../../tools/perf/gesture-probes.mjs";

const origin = "https://mail-navigation.test";
let browser: Browser;
let html: string;

beforeAll(async () => {
  const bundle = await build({
    entryPoints: ["apps/webapp/test/mail-navigation/page.tsx"],
    outdir: "out",
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    conditions: ["ohmail-source"],
    jsx: "automatic",
    loader: { ".woff2": "dataurl" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const css = bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
  const js = bundle.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  html = `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <style>${css}html,body,#root{margin:0;height:100%}</style>
    <body class="today"><div id="root"></div>
    <script type="module">${js.replace(/<\/script/g, "<\\/script")}</script></body></html>`;
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

it("the action clock refuses a result already visible", async () => {
  const page = await browser.newPage();
  await page.setContent(`<button>Show</button><button>Flash</button><output>Ready</output>
    <script>
      const result = document.querySelector("output");
      document.querySelector("button").onclick = () => result.hidden = false;
      document.querySelector("button:last-of-type").onclick = () => {
        result.hidden = false;
        requestAnimationFrame(() => result.hidden = true);
      };
    </script>`);
  const press = (index: number, selector = "output", timeout = 1000) => {
    const button = page.locator("button").nth(index);
    return measurePress(button, () => button.click(), [[{ selector }]], timeout, "pointerdown");
  };
  expect((await press(0)).why).toMatch(/already visible/);
  expect(await press(0, "aside")).toMatchObject({
    ms: null,
    why: expect.stringContaining("did not become visible"),
  });
  await page.locator("output").evaluate((node) => node.setAttribute("hidden", ""));
  expect(await press(1)).toMatchObject({ ms: null, why: expect.stringContaining("did not become visible") });
  expect((await press(0, "output", 8000)).ms).toBeGreaterThan(0);
  await page.close();
}, 15000);

function report(name: string, ms: number, ...counts: (string | number)[]) {
  console.log(name, Math.round(ms), "ms", ms >= 100 ? "slow" : "ok", ...counts);
}

it("every ordinary action reaches its own visible destination", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
  page.setDefaultTimeout(8000);
  await page.clock.setFixedTime(new Date(Date.UTC(2026, 10, 10, 9)));
  await page.route(`${origin}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto(origin + "?budget#/ohbox");
  await page.locator('.oh-row[data-id="inbox-2"]').waitFor();
  expect(await page.evaluate(() => window.budget?.ready)).toEqual({
    letters: 5000,
    events: 5000,
    accounts: 1,
    calendars: 1,
    overlaps: 10,
  });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });

  const session = await page.context().newCDPSession(page);
  const ticks = await session.send("Performance.enable", { timeDomain: "threadTicks" }).then(
    () => true,
    () => false,
  );
  async function cpu() {
    if (!ticks) return 0;
    const { metrics } = await session.send("Performance.getMetrics");
    return metrics.find((metric) => metric.name === "ThreadTime")?.value ?? 0;
  }
  async function snapshot() {
    if (!ticks) return null;
    const { metrics } = await session.send("Performance.getMetrics");
    const map: Record<string, number> = {};
    for (const metric of metrics) map[metric.name] = metric.value ?? 0;
    return map;
  }
  // How the action's processor time divides, on its own line so ab.sh still reads the one above.
  function partsLine(before: Record<string, number> | null, after: Record<string, number> | null) {
    if (!before || !after) return "";
    const ms = (name: string) => ((after[name] ?? 0) - (before[name] ?? 0)) * 1000;
    const script = Math.round(ms("ScriptDuration"));
    const layout = Math.round(ms("LayoutDuration"));
    const style = Math.round(ms("RecalcStyleDuration"));
    const other = Math.round(Math.max(0, ms("TaskDuration") - script - layout - style));
    const layouts = Math.round((after.LayoutCount ?? 0) - (before.LayoutCount ?? 0));
    const recalcs = Math.round((after.RecalcStyleCount ?? 0) - (before.RecalcStyleCount ?? 0));
    return `  script ${script} layout ${layout} style ${style} other ${other} ms, ${layouts} layouts ${recalcs} recalcs`;
  }
  const nav = (name: RegExp) =>
    page
      .getByRole("button", { name })
      .and(page.locator(":is(nav button, .oh-switcher button):not([inert] *):visible"))
      .first();
  const root = page.locator("body");
  const row = (n: number) => `.ob-scroll .oh-row[data-id="inbox-${n}"]`;
  const limits: Record<string, number> = { Month: 252, Day: 610, Week: 70, After: 70, Event: 70 };
  async function press(name: string, target: Locator, effect: Match[][], key?: string) {
    await target.waitFor();
    const before = await cpu();
    const beforeParts = await snapshot();
    const result = await measurePress(
      target,
      () => (key ? page.keyboard.press(key) : target.click()),
      effect,
      8000,
      key ? "keydown" : "pointerdown",
    );
    const work = ((await cpu()) - before) * 1000;
    const afterParts = await snapshot();
    if (!result.ms || result.ms <= 0) throw new Error(name + " " + result.why);
    const counts = await page.evaluate(() => ({
      rows: document.querySelectorAll(".oh-row[data-listing]").length,
      events: document.querySelectorAll("[data-record]").length,
      loads: window.budget.loads,
      seeds: window.budget.seeds,
    }));
    const limit = limits[name.split(" ")[0]!];
    report(
      name,
      result.ms,
      ...(work ? [Math.round(work), "cpu ms"] : []),
      counts.rows,
      "rows",
      counts.events,
      "events",
    );
    console.log(partsLine(beforeParts, afterParts));
    if (limit !== undefined) {
      expect.soft(counts.events, name).toBeGreaterThan(0);
      expect.soft(counts.events, name).toBeLessThanOrEqual(limit);
    }
    expect.soft(counts.loads, name).toBe(1);
    expect.soft(counts.seeds, name).toBe(1);
    expect.soft(counts.rows, name).toBeLessThan(100);
    return result;
  }

  const reader = '[role="region"][aria-label="Open message"]';
  const letter = (n: number) => [
    [
      { selector: reader, includes: `Atlas sample ${n}` },
      { selector: reader, includes: `The text of inbox-${n}.` },
    ],
  ];
  await press("Open", page.locator(row(2)), letter(2));
  await press("Next", root, letter(3), "j");
  await press("Previous", root, letter(2), "k");
  await page.keyboard.press("Escape");

  async function select(n: number, name: string) {
    await page.locator(row(n)).locator("..").getByRole("button", { name: "Select the message" }).click();
    const bar = page.getByRole("toolbar", { name: "Selection" });
    await bar.waitFor();
    const button = bar.getByRole("button", { name, exact: true });
    if (await button.isVisible()) return button;
    await bar.getByRole("button", { name: "More", exact: true }).click();
    return page.getByRole("menuitem", { name, exact: true });
  }
  const undo = { selector: ".oh-report button", includes: "Undo" };
  await (await select(5, "Move")).click();
  await press("Move", page.getByRole("menuitem", { name: "News", exact: true }), [
    [{ selector: row(5), hidden: true }, undo],
  ]);
  await page.waitForFunction(() => window.budget.folder("inbox-5") === "ohmail/News");
  await press("Undo", page.getByRole("button", { name: /^Undo/ }).first(), [[{ selector: row(5) }]]);
  await page.waitForFunction(() => window.budget.folder("inbox-5") === "INBOX");
  await page.locator(row(4) + "[data-unread]").waitFor();
  await press("Read", await select(4, "Read"), [
    [{ selector: row(4) + ":not([data-unread])" }],
    [
      { selector: row(4), hidden: true },
      { selector: ".oh-report-said", includes: "· Read" },
    ],
  ]);

  await page.waitForFunction(() => window.budget.unread === false);
  const editor = '[role="region"][aria-label="New message"]';
  await press("Write", nav(/^Write$/), [[{ selector: editor + ' input[aria-label="To"]:enabled' }]]);
  async function type(name: string, selector: string, word: string) {
    const field = page.locator(selector);
    await field.click();
    const original = await field.elementHandle();
    let start = 0;
    for (let i = 0; i < word.length; i++) {
      const value = word.slice(0, i + 1);
      const match = name === "Body" ? { selector, includes: value } : { selector, value };
      const result = await press(
        word.length === 1 ? name : name + " key " + (i + 1),
        field,
        [[match]],
        word[i],
      );
      expect(
        await original.evaluate(
          (node) =>
            node.isConnected &&
            document.activeElement === node &&
            (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement
              ? node.selectionStart
              : getSelection()?.focusOffset),
        ),
      ).toBe(i + 1);
      if (!i) start = result.inputMs!;
      if (i && value === word) report(name, result.presentedMs! - start, word.length, "keys");
    }
  }
  await type("Subject", editor + ' [aria-label="Subject"]', "x");
  await type("Body", editor + ' [aria-label="Message"]', "y");
  await page.keyboard.press("Escape");
  const search = 'input[aria-label="Search"]';
  await press("Search", nav(/^Search$/), [[{ selector: search + ":focus" }]]);
  const index = await page.evaluate(() => window.budget.index);
  await type("Search word", search, "Atlas");
  await page.locator('[data-hit="inbox-2"]').waitFor();
  expect.soft((await page.evaluate(() => window.budget.index)) - index).toBeLessThanOrEqual(1);
  await press("Receipts", nav(/^Receipts/), [
    [{ selector: "[data-stream-item]", includes: "Workshop receipt 0" }],
  ]);
  const waiting = { selector: "[data-screener-list]", includes: "A new request" };
  await press("Screener", nav(/^Screener/), [[waiting]]);
  await page.locator("[data-screener-list] .oh-row[data-id]").first().click();
  await press("Allow sender", page.locator(".oh-actionpanel").getByRole("button", { name: /Ohbox/ }), [
    [{ ...waiting, hidden: true }, undo],
  ]);
  await page.waitForFunction(() => window.budget.folder("waiting") === "INBOX", undefined, {
    timeout: 16000,
  });
  expect
    .soft(await page.evaluate(() => window.budget.requests))
    .toEqual(["move", "move", "mark_seen", "screener_decide"]);
  await press("Settings", nav(/^Settings/), [
    [
      { selector: 'nav[aria-label="Settings sections"] [aria-current="page"]', includes: "General" },
      { selector: ".oh-settingssheet" },
    ],
  ]);

  await page.evaluate(() => {
    location.hash = "#/cal/week";
  });
  await page.locator('.cw-week [data-record="visit-2500"]').waitFor();
  for (const pass of ["first", "second"]) {
    for (const [name, key, view] of [
      ["Month", "3", ".cal-mo"],
      ["Day", "1", ".cd-day"],
      ["Week", "2", ".cw-week"],
    ] as const) {
      const destination: Match =
        name === "Month"
          ? { selector: ".cal-mo .oh-mo-n[data-today]", includes: "10" }
          : { selector: view + " [data-record]", attribute: ["data-record", "visit-2500"] };
      await press(name + " " + pass, root, [[destination]], key);
    }
  }
  const visit = '.cw-week [data-record="visit-2574"]';
  await press("After week", page.getByRole("button", { name: "After", exact: true }).first(), [
    [{ selector: visit }, { selector: '.cw-week [data-record="visit-2500"]', hidden: true }],
  ]);
  await press("Event dialog", page.locator(visit).first(), [
    [{ selector: '[role="dialog"]', includes: "Visit 2574" }],
  ]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("1");
  const grid = page.locator(".cd-day .oh-tg-scroll");
  const firstHour = () =>
    grid.evaluate((node) => {
      const top = node.getBoundingClientRect().top;
      return [...node.querySelectorAll(".oh-tg-hr")].find((hour) => hour.getBoundingClientRect().bottom > top)
        ?.textContent;
    });
  await grid.locator('[data-record="visit-2574"]').waitFor();
  const screens = await grid.evaluate((node) => {
    node.scrollTop = 0;
    return (node.scrollHeight - node.clientHeight) / node.clientHeight;
  });
  const first = await firstHour();
  const scroll = await measureScroll(page, grid, { screens, timeoutMs: 8000 });
  expect(scroll.reached).toBe(true);
  expect(await firstHour()).not.toBe(first);
  expect(
    await grid.evaluate((node) => {
      const hour = [...node.querySelectorAll<HTMLElement>(".oh-tg-hr")].find(
        (el) => el.textContent === "11:00",
      )!;
      const event = node.querySelector<HTMLElement>('[data-record="visit-2574"]')!;
      return Math.abs(event.offsetTop - hour.offsetTop);
    }),
  ).toBeLessThan(3);
  expect(scroll.firstMoveMs).toBeGreaterThan(0);
  report("Scroll", scroll.firstMoveMs!, scroll.frameCount!, "frames");
  if (scroll.maxFrameMs != null)
    report("Longest frame", scroll.maxFrameMs, scroll.frameCount! - 1, "intervals");
  await page.close();
}, 90000);
