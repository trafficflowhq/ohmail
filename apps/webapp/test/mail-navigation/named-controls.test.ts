import { chromium, type Browser } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";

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

// A place may share one name past the limit only if it is excused here.
// Each entry is a finding for a repair job: the count sits in the comment.
const excusedSharedNames: Record<string, string[]> = {
  // Ohbox: 18 times each — the per-row buttons beside sender and subject text
  Ohbox: [
    'button "Select the message"',
    'button "Move sender to News · s r"',
    'button "Move sender to Receipts · s c"',
    'button "Move sender to Screened out · s n"',
    'button "Mark unread"',
  ],
  // Open letter: the same row buttons still in the tree while reading, 22 times each
  "Open letter": [
    'button "Select the message"',
    'button "Move sender to News · s r"',
    'button "Move sender to Receipts · s c"',
    'button "Move sender to Screened out · s n"',
    'button "Mark unread"',
  ],
};

// An unnamed control is excused per place as: role under <nearest named parent>.
const excusedUnnamed: Record<string, string[]> = {};

const controlRoles = new Set([
  "button",
  "link",
  "checkbox",
  "switch",
  "radio",
  "combobox",
  "textbox",
  "menuitem",
  "tab",
  "slider",
]);

interface AxNode {
  nodeId: string;
  parentId?: string;
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: string };
  childIds?: string[];
}

interface Control {
  role: string;
  name: string;
  parent: string;
}

function controlsIn(nodes: AxNode[]): Control[] {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const found: Control[] = [];
  const walk = (node: AxNode, inherited: string) => {
    const raw = node.role?.value ?? "";
    const name = node.name?.value ?? "";
    const role = raw.toLowerCase().replace(/[^a-z]/g, "");
    if (controlRoles.has(role) && !node.ignored) found.push({ role, name, parent: inherited });
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) walk(child, name || inherited);
    }
  };
  for (const node of nodes) if (!node.parentId) walk(node, "");
  return found;
}

function blankKey(control: Control): string {
  return `${control.role} under ${control.parent || "nothing"}`;
}

function table(place: string, list: Control[], violations: string[]) {
  const unnamed = list.filter((control) => !control.name.trim());
  const shared = new Map<string, number>();
  for (const control of list) {
    const key = `${control.role} "${control.name}"`;
    shared.set(key, (shared.get(key) ?? 0) + 1);
  }
  const over = [...shared].filter(([, count]) => count > 5).sort((a, b) => b[1] - a[1]);
  const blanks = new Map<string, number>();
  for (const control of unnamed) blanks.set(blankKey(control), (blanks.get(blankKey(control)) ?? 0) + 1);
  console.log(`${place}: ${list.length} controls, ${unnamed.length} without a name`);
  for (const [key, count] of over) console.log(`  shared over five: ${key} x${count}`);
  for (const [key, count] of blanks) console.log(`  unnamed: ${key} x${count}`);
  for (const control of unnamed) {
    if (!excusedUnnamed[place]?.includes(blankKey(control))) violations.push(`${place}: ${blankKey(control)}`);
  }
  for (const [key, count] of over) {
    if (!excusedSharedNames[place]?.includes(key)) violations.push(`${place}: ${key} x${count}`);
  }
}

it("every control the speed walk visits carries a name of its own", async () => {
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
  const nav = (name: RegExp) =>
    page
      .getByRole("button", { name })
      .and(page.locator(":is(nav button, .oh-switcher button):not([inert] *):visible"))
      .first();
  const reader = '[role="region"][aria-label="Open message"]';
  const violations: string[] = [];
  const session = await page.context().newCDPSession(page);
  await session.send("Accessibility.enable");
  async function audit(place: string) {
    const { nodes } = (await session.send("Accessibility.getFullAXTree")) as { nodes: AxNode[] };
    table(place, controlsIn(nodes), violations);
  }

  await audit("Ohbox");

  await page.locator('.ob-scroll .oh-row[data-id="inbox-2"]').click();
  await page.locator(reader).filter({ hasText: "Atlas sample 2" }).waitFor();
  await audit("Open letter");
  await page.keyboard.press("Escape");

  await nav(/^Write$/).click();
  await page.locator('[role="region"][aria-label="New message"] input[aria-label="To"]').waitFor();
  await audit("Write");
  await page.keyboard.press("Escape");

  await nav(/^Search$/).click();
  await page.locator('input[aria-label="Search"]').waitFor();
  await audit("Search");

  await nav(/^Screener/).click();
  await page.locator("[data-screener-list]").filter({ hasText: "A new request" }).waitFor();
  await audit("Screener");

  await nav(/^Settings/).click();
  await page.locator('nav[aria-label="Settings sections"] [aria-current="page"]').filter({ hasText: "General" }).waitFor();
  await audit("Settings");

  await page.evaluate(() => {
    location.hash = "#/cal/week";
  });
  await page.locator('.cw-week [data-record="visit-2500"]').waitFor();
  await audit("Week");

  await page.locator('.cw-week [data-record="visit-2500"]').first().click();
  await page.locator('[role="dialog"]').filter({ hasText: "Visit 2500" }).waitFor();
  await audit("Open event");
  await page.keyboard.press("Escape");

  await page.keyboard.press("1");
  await page.locator(".cd-day [data-record]").first().waitFor();
  await audit("Day");

  await page.keyboard.press("3");
  await page.locator(".cal-mo .oh-mo-n[data-today]").filter({ hasText: "10" }).waitFor();
  await audit("Month");

  expect.soft(violations, "controls without a name of their own").toEqual([]);
  await page.close();
}, 240000);