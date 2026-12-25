import { prepareScreen } from "./run.mjs";
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { inspectScreen, settleScreen, viewReady } from "./guard.mjs";

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
});
afterAll(async () => browser?.close());

async function inspect(html: string, width = 1024) {
  await page.setViewportSize({ width, height: 700 });
  await page.setContent(`<style>body{font:16px/24px monospace;margin:0}</style>${html}`);
  return (await page.evaluate(inspectScreen, { screen: "fixture", surface: "web" })).map(
    (issue) => issue.rule,
  );
}

it.each([
  ["blank", '<nav><button><span class="oh-railentry-name">·</span> 7</button></nav>'],
  ["blank", "<h2><i>●</i> .</h2>"],
  ["blank", '<p class="oh-empty-label">…</p>'],
  ["blank", '<button aria-label="Send">.</button>'],
  ["blank", '<button title="Close"><svg width="16" height="16"></svg></button>'],
  ["title", '<button aria-label="Close" title="Close"><svg width="16" height="16"></svg></button>'],
  ["blank", '<a href="#x"><svg width="18" height="18"></svg></a>'],
  ["title", '<a href="#x" aria-label="Help" title="Help"><svg width="18" height="18"></svg></a>'],
  ["blank", '<div role="menuitem"><svg width="18" height="18"></svg></div>'],
  ["blank", "<label><span hidden>Subject</span></label>"],
  ["blank", '<input type="text">'],
  ["overflow", '<p style="width:30px;overflow:hidden">Unabridged</p>'],
  ["overflow", '<p style="height:20px;overflow:hidden">One<br>Two</p>'],
  [
    "clipped",
    '<div style="width:60px;overflow:hidden"><div style="width:500px;text-align:right">Save</div></div>',
  ],
  ["clipped", '<section style="position:absolute;left:990px;width:180px">Preferences</section>'],
  ["split", '<label style="display:block;width:98px;word-break:break-all">Wiederholen</label>'],
  ["toast", '<div class="oh-report">Sent<br>Undo</div>'],
  ["fixed", '<div class="oh-composer-foot" style="margin-top:750px"><button>Send</button></div>'],
  ["fixed", '<div role="dialog"><footer style="margin-left:1100px"><button>Save</button></footer></div>'],
  [
    "fixed",
    '<div style="height:30px;overflow:auto"><div style="height:50px"></div><p class="oh-attachroom">Size</p></div>',
  ],
  ["units", "<p>900 Minuten vorher</p>"],
  ["units", "<p>Remind me <b>900</b> minutes before</p>"],
  ["translation", "<span>action.list.menu</span>"],
  ["translation", '<button aria-label="compose.send"><svg width="16" height="16"></svg></button>'],
  ["overlap", '<button>Archive</button><button style="margin-left:-15px">Send</button>'],
  ["overlap", '<button>Reply</button><div style="position:absolute;inset:0">Cover</div>'],
])("detects %s in %s", async (rule, html) => {
  expect(await inspect(html)).toContain(rule);
});

it("counts lines on a phone, including breaks inside one text node", async () => {
  expect(
    await inspect('<div class="oh-report" style="width:70px">Moved to the archive</div>', 390),
  ).toContain("toast");
});

it("counts the words of a notice and not the verb that stands between two lines of them", async () => {
  const notice = (words: string) =>
    `<div class="oh-report" style="display:flex;align-items:center;width:220px"><span style="width:120px">${words}</span><button type="button">Undo</button></div>`;
  expect(await inspect(notice("Moved to<br>the archive"), 390)).not.toContain("toast");
  expect(await inspect(notice("Moved<br>to the<br>archive"), 390)).toContain("toast");
});

it("accepts intentional ellipses, scrollable content, named icons, and two phone lines", async () => {
  expect(
    await inspect(
      `
    <p style="width:40px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Workshop</p>
    <label style="display:block;width:70px">Two words</label>
    <div style="height:25px;overflow:auto"><p>First</p><p>Second</p></div>
    <button aria-label="Close"><svg width="16" height="16"><path d="M 0 0 L 16 16"/></svg></button>
    <div class="oh-report">Sent<br>Undo</div>
    <p>15 Minuten vorher</p>`,
      390,
    ),
  ).toEqual([]);
});

it("keeps unread counts and shortcut hints out of navigation labels", async () => {
  expect(
    await inspect(
      '<nav><button aria-label="Action"><svg width="20" height="20"></svg><span class="oh-dock-count">5</span><kbd>g</kbd></button></nav>',
    ),
  ).toContain("blank");
});

it("identifies a missing label even when the entire button collapses", async () => {
  expect(await inspect('<button style="padding:0;border:0"></button>')).toContain("blank");
});

it("detects a raw interval after an already readable one", async () => {
  expect(await inspect("<p>15 minutes before or 900 minutes before</p>")).toContain("units");
});

it("checks clipped labels in fixed overlays", async () => {
  expect(
    await inspect(
      '<aside style="position:fixed;width:40px;overflow:hidden"><label style="display:block;width:200px">Wiederholen</label></aside>',
    ),
  ).toContain("clipped");
});

it("checks the actions themselves when the dialog footer fits", async () => {
  expect(
    await inspect(
      '<div class="oh-dialog-acts"><button style="position:relative;left:1100px">Save</button></div>',
    ),
  ).toContain("fixed");
});

it("detects a settings detail pane sticking out even when its text fits", async () => {
  expect(await inspect('<div class="oh-sheet-scroll" style="width:1120px"><h2>General</h2></div>')).toContain(
    "clipped",
  );
});

it("detects an unreadable field hint", async () => {
  expect(await inspect('<input placeholder="Add a sender" style="width:24px">')).toContain("clipped");
});

it.each([
  [
    "blank",
    '<nav data-settings-menu><div class="oh-row" role="button"><span class="oh-row-who">·</span><span class="oh-row-subject">Appearance and language</span></div></nav>',
  ],
  [
    "blank",
    '<nav data-settings-menu><div class="oh-row" role="button"><span class="oh-row-subject">Appearance and language</span></div></nav>',
  ],
  ["blank", '<a class="oh-control oh-button" href="#join">·</a>'],
  [
    "fixed",
    '<div class="oh-composer-foot">Attachments</div><div class="write-verbs"><button data-id="send" style="position:fixed;top:750px">Send</button></div>',
  ],
  ["translation", "<h2>action.list.title (1)</h2>"],
  ["clipped", '<div style="height:0;overflow:hidden"><h2>Settings</h2></div>'],
])("reports %s independently of surrounding text in %s", async (rule, html) => {
  expect(await inspect(html)).toContain(rule);
});

it.each(["onboarding", "signin"])("refuses the wrong document language on %s", async (screen) => {
  await page.setContent('<html lang="en"><body><h1>Welcome</h1></body></html>');
  expect(await page.evaluate(inspectScreen, { screen, language: "de", surface: "desktop" })).toContainEqual(
    expect.objectContaining({ rule: "language" }),
  );
});

it.each([
  [
    "full-navigation",
    '<nav><div data-rail-id="action"><button class="oh-railentry">Action</button></div></nav>',
    "news",
  ],
  [
    "settings",
    '<nav data-settings-menu><div data-id="general" class="oh-row"><span class="oh-row-who">General</span></div></nav>',
    "notifications",
  ],
  ["settings", "<nav data-settings-menu></nav>", "desktop"],
  ["calendar-settings", '<nav data-settings-menu="calendar"></nav>', "calmail"],
])("reports the missing destination on %s even when other rows remain", async (screen, html, detail) => {
  await page.setContent(html);
  expect(await page.evaluate(inspectScreen, { screen, surface: "desktop" })).toContainEqual(
    expect.objectContaining({ rule: "destination", detail }),
  );
});

it.each(["ohbox", "action", "news", "receipts", "later", "parked", "resurface"])(
  "rejects a loading pane for empty %s",
  async (id) => {
    await page.setContent(
      '<div class="oh-empty" role="status"><p class="oh-text oh-display oh-empty-label">Loading</p></div>',
    );
    await page.evaluate((path) => {
      location.hash = "#/" + path;
    }, id);
    expect(
      await page.evaluate(inspectScreen, { screen: id + "-empty", surface: "web", emptyPath: id }),
    ).toContainEqual(expect.objectContaining({ rule: "unsettled" }));
  },
);

it("seeds a signed-out desktop's language before the window starts", async () => {
  const { openPage } = await import("./bench.mjs");
  const origin = "https://window.test";
  const { page: door } = await openPage(
    browser,
    { origin, surface: "desktop", width: 390, language: "de" },
    "signin",
  );
  try {
    await door.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<script>document.title=localStorage.getItem("ohmail.locale")||"en"</script>',
      }),
    );
    await door.goto(origin);
    expect(await door.title()).toBe("de");
  } finally {
    await door.close();
  }
});

it.each([
  ["oh-row-address", "oh-row-address-words"],
  ["oh-row-labels", "oh-tag"],
  ["sc-mailbox-badge", "oh-tag"],
])("allows only the optional metadata wrapped entirely out of %s", async (slot, item) => {
  const html = (
    width: number,
  ) => `<div class="${slot}" style="display:flex;flex-wrap:wrap;width:${width}px;height:24px;overflow:hidden">
 <span style="flex:none;width:0;height:24px"></span>
 <span class="${item}" style="flex:none;height:24px;width:110px">Exhibition</span></div>`;
  expect(await inspect(html(0))).toEqual([]);
  expect(
    await inspect('<div class="' + slot + '" style="height:0;overflow:hidden"><h2>General</h2></div>'),
  ).toContain("clipped");
});

it("sends the host-bound session on the first web request", async () => {
  const { openPage } = await import("./bench.mjs");
  const origin = "http://localhost";
  const { page: app } = await openPage(
    browser,
    { origin, surface: "web", width: 390, language: "en" },
    "full",
  );
  try {
    await app.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "Ready" }));
    const response = await app.goto(origin);
    const jar = await response?.request().headerValue("cookie");
    for (const name of ["session", "csrf", "resume", "owner"]) {
      expect(jar?.split("; ").some((part) => part.startsWith("__Host-tf_" + name + "="))).toBe(true);
    }
  } finally {
    await app.close();
  }
});

it.each(["compose", "recipients", "attachments"])("requires visible Send on %s", async (screen) => {
  await page.setContent('<div class="write-verbs"><button data-id="send" hidden>Send</button></div>');
  expect(await page.evaluate(inspectScreen, { screen, surface: "web" })).toContainEqual(
    expect.objectContaining({ rule: "destination", detail: "send" }),
  );
});

it("checks both edit actions against the scrolling boundary", async () => {
  const issues = await inspect(
    '<div style="height:40px;overflow:auto"><div style="height:50px"></div><div class="oh-evform-verbs"><button>Cancel</button><button>Save</button></div></div>',
    390,
  );
  expect(issues.filter((rule) => rule === "fixed")).toHaveLength(2);
});

it("rejects an editor without both reachable actions", async () => {
  await page.setContent(
    '<div class="oh-evform-verbs"><button>Cancel</button><button style="pointer-events:none">Save</button></div>',
  );
  expect(await page.evaluate(inspectScreen, { screen: "edit-repeating", surface: "desktop" })).toContainEqual(
    expect.objectContaining({ rule: "unreachable" }),
  );
});

it("settles the card entry before capture even with a looping child", async () => {
  await page.setContent(
    '<style>@keyframes enter{from{opacity:0}to{opacity:1}} .oh-ecard{animation:enter 400ms both} i{animation:enter 1s infinite}</style><div class="oh-ecard"><i></i></div>',
  );
  await page.evaluate(settleScreen);
  expect(await page.locator(".oh-ecard").evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
});

it("waits for the pane and the editor behind their headings and controls", async () => {
  const head = '<div data-reading-scroll><div class="oh-settingshead-title">Title</div><div class="oh-sheet-run">';
  const pane = '<div class="oh-settingline">Mode</div>';
  await page.setContent(head);
  expect(await page.evaluate(viewReady, "settings-general")).toBe(false);
  await page.setContent(head + pane + '<div role="status" class="oh-empty">Loading</div>');
  expect(await page.evaluate(viewReady, "settings-general")).toBe(false);
  await page.setContent(head + pane);
  expect(await page.evaluate(viewReady, "settings-general")).toBe(true);
  await page.setContent('<div class="oh-composer-foot">Send</div>');
  expect(await page.evaluate(viewReady, "compose")).toBe(false);
  await page.setContent(head + '<div class="oh-composer"><div contenteditable="true">Body</div></div><div aria-busy="true"></div>');
  expect(await page.evaluate(viewReady, "compose")).toBe(false);
  await page.locator("[aria-busy]").evaluate((node) => node.removeAttribute("aria-busy"));
  expect(await page.evaluate(viewReady, "compose")).toBe(true);
});


it("fails a compose visit with a missing editor before settling the screen", async () => {
  const probe = await browser.newPage();
  try {
    probe.setDefaultTimeout(300);
    const issues: { rule: string; detail: string }[] = [];
    const reach = () => probe.setContent('<div class="oh-composer"><footer class="oh-composer-foot"></footer></div>');
    await prepareScreen(probe, "compose", reach, issues);
    expect(issues).toEqual([{rule:"unreached", detail:"TimeoutError"}]);
  } finally {
    await probe.close();
  }
});

it("counts launch scripts through the usable list even when inspection runs late", async () => {
  const { sample } = await import("./launch-bytes.mjs");
  const probe = await browser.newPage();
  try {
    await probe.setContent('<div class="ob-list">Workshop</div>');
    await probe.evaluate(() => {
      const resource = (startTime: number) => ({
        name: "data:text/javascript,view.js",
        startTime, decodedBodySize: 30, encodedBodySize: 10,
      });
      Object.assign(window, {listUsable: 5});
      Object.defineProperty(performance, "getEntriesByType", { value: () => [resource(3),resource(5),resource(6)] });
    });
    const result = await sample({
      goto: async () => {},
      waitForFunction: probe.waitForFunction.bind(probe),
      evaluate: probe.evaluate.bind(probe),
    }, "web", "");
    expect(result).toMatchObject({ files: 2, decoded: 60, encoded: 20, mark: true });
  } finally {
    await probe.close();
  }
});
