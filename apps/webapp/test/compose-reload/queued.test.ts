import { storeMessage } from "../_store-fixture.js";
import { randomUUID } from "node:crypto";
import { chromium, webkit, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { makeTestDb } from "@trafficflow/db/testing";
import { drafts, mailboxes, outboundSends } from "@trafficflow/db";
import { dbFor, SendService } from "@trafficflow/services";
import type { EngineMutation } from "@ohmail/wire";
import type { OhmailEngine } from "@ohmail/client-engine";

const origin = "https://mail.invalid/";
let browser: Browser;
let html: string;
beforeAll(async () => {
  const bundle = await build({
    entryPoints: ["apps/webapp/test/compose-reload/page.tsx"],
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
  html = `<!doctype html><html lang="en"><style>${css}html,body,#root{margin:0;height:100%}</style>
  <body class="today"><div id="root"></div><script type="module">${js.replace(/<\/script/g, "<\\/script")}</script></body></html>`;
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const undo = (page: Page) => page.getByRole("button", { name: "Undo", exact: true }).first();
const editor = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const subject = "Workshop plans";
const body = "Friday before noon.";
async function write(page: Page, desktop = false) {
  page.setDefaultTimeout(5000);
  await page.goto(origin + (desktop ? "?desktop" : "") + "#/compose");
  await editor(page).waitFor();
  const to = page.getByRole("combobox", { name: "To", exact: true });
  await to.fill(["friend", "example.invalid"].join("@"));
  await to.press("Enter");
  await page.locator('[data-line-id="to"] [data-person]').waitFor();
  await page.getByLabel("Subject", { exact: true }).fill(subject);
  await editor(page).fill(body);
}
async function press(page: Page, immediate = false, desktop = false) {
  await write(page, desktop);
  const button = page.getByRole("button", { name: "Send", exact: true });
  if (immediate)
    await page.evaluate(() => {
      const { engine } = window as unknown as { engine: OhmailEngine };
      const store = engine.store;
      const commit = store.commitLocal.bind(store);
      store.commitLocal = (rows, removed) => {
        if (
          rows.some((row) => (row.entity as { mutation?: EngineMutation }).mutation?.kind === "mail_send")
        ) {
          Object.assign(window, { writingOutbox: true });
          return new Promise<void>(() => {});
        }
        return commit(rows, removed);
      };
    });
  await button.click();
  if (immediate) {
    await page.waitForFunction(() => "writingOutbox" in window);
    return;
  }
  await undo(page).waitFor();
}
async function open(client = browser, touch = false, width?: number) {
  const context = await client.newContext({
    reducedMotion: "reduce",
    hasTouch: touch,
    ...(width ? { viewport: { width, height: width === 390 ? 844 : 768 }, hasTouch: width === 390 } : {}),
  });
  await context.route(origin + "**", (route) => route.fulfill({ contentType: "text/html", body: html }));
  const page = await context.newPage();
  return { page, context };
}
it.each([false, true])(
  "keeps Undo on reload and gives back one editable letter, immediate=%s",
  async (immediate) => {
    const { page, context } = await open();
    const mutations: string[] = [];
    let creates = 0;
    try {
      await context.exposeFunction("submit", (m: EngineMutation) => {
        mutations.push(m.kind);
        if (m.kind === "draft_save" && !m.draftId) creates++;
        return { changes: [], seq: null, entityId: "saved" };
      });
      await press(page, immediate);
      await page.reload();
      await undo(page).click({ timeout: 3000 });
      await editor(page).waitFor();
      expect(await editor(page).textContent()).toContain(body);
      await expect
        .poll(() => mutations.filter((kind) => kind === "draft_save").length, { timeout: 6000 })
        .toBe(1);
      expect(mutations).not.toContain("mail_send");
      expect(creates).toBe(1);
    } finally {
      await context.close();
    }
  },
  30000,
);

it.each([
  { again: false, delay: 0 },
  { again: true, delay: 0 },
  { again: false, delay: 3000 },
  { again: false, delay: 6000 },
])(
  "replays a lost answer once without a draft, reload before collection=$again, collection delay=$delay",
  async ({ again, delay }) => {
    const db = await makeTestDb();
    const accountId = randomUUID();
    const [mailbox] = await db
      .insert(mailboxes)
      .values({ accountId, provider: "imap", address: ["writer", "example.invalid"].join("@") })
      .returning();
    const ctx = {
      db: dbFor(db, accountId),
      accountId,
      userId: null,
      now: () => new Date(),
      requestId: "send",
    };
    const { page, context } = await open();
    let deliveries = 0;
    let attempts = 0;
    let creates = 0;
    const sends = new Set<string>();
    let sentRow: string | undefined;
    const service = new SendService();
    const draft = async (m: Extract<EngineMutation, { kind: "draft_save" | "mail_send" }>) => {
      const [row] = await db
        .insert(drafts)
        .values({
          accountId,
          mailboxId: mailbox!.id,
          subject: m.subject,
          body: m.body,
          to: m.to,
          status: "draft",
        })
        .returning();
      return row!.id;
    };
    let release!: () => void;
    const lost = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await context.exposeFunction("submit", async (m: EngineMutation, id: string) => {
        if (m.kind === "draft_save") {
          if (!m.draftId) creates++;
          return { changes: [], seq: null, entityId: m.draftId ?? (await draft(m)) };
        }
        if (m.kind !== "mail_send") return { changes: [], seq: null };
        sends.add(id);
        const first = ++attempts === 1;
        sentRow ??= await draft(m);
        await service.send(ctx, sentRow, id, {
          openSendAdapter: async () => ({
            async send(letter) {
              deliveries++;
              return { providerMessageId: letter.messageId! };
            },
            async messageInSent() {
              return false;
            },
            async close() {},
          }),
        });
        if (first) await lost;
        return { changes: [], seq: null, sentDraftId: sentRow };
      });
      await press(page);
      await expect.poll(() => deliveries, { timeout: 12000 }).toBe(1);
      if (delay) await page.evaluate(() => sessionStorage.setItem("bootBeforeFrame", "yes"));
      await page.reload();
      await expect.poll(() => attempts, { timeout: 8000 }).toBe(2);
      release();
      await page.waitForFunction(() =>
        (window as unknown as { engine?: OhmailEngine }).engine?.hasLateResults(),
      );
      if (delay) {
        await page.waitForTimeout(delay);
        expect(creates).toBe(0);
      } else {
        await page.goto(origin + "#/drafts");
        await page.locator('.drafts-empty, [role="list"][aria-label="Drafts"]').first().waitFor();
        if (again) await page.reload();
      }
      await page.evaluate(() => (window as unknown as { collect: () => void }).collect());
      await page.waitForFunction(() => {
        const { engine } = window as unknown as { engine: OhmailEngine };
        return engine.drainsCompleted() > 0 && !engine.waitingSends().length && !engine.hasLateResults();
      });
      if (delay) await page.goto(origin + "#/drafts");
      await page.reload();
      await page.locator('.drafts-empty, [role="list"][aria-label="Drafts"]').first().waitFor();
      expect({ attempts, deliveries, distinct: sends.size }).toEqual({
        attempts: 2,
        deliveries: 1,
        distinct: 1,
      });
      expect(creates).toBe(0);
      expect(await db.select({ status: outboundSends.status }).from(outboundSends)).toEqual([
        { status: "sent" },
      ]);
      expect(await db.select({ status: drafts.status }).from(drafts)).toEqual([{ status: "sent" }]);
      expect(await page.getByText(subject, { exact: true }).count()).toBe(0);
    } finally {
      release();
      await context.close();
    }
  },
  60000,
);

it("keeps one queued send through a reload, an offline retry and a second tab", async () => {
  const { page, context } = await open();
  let online = false;
  let attempts = 0;
  let deliveries = 0;
  let creates = 0;
  const sends = new Set<string>();
  try {
    await context.exposeFunction("submit", (m: EngineMutation, id: string) => {
      if (m.kind === "draft_save") creates++;
      if (m.kind !== "mail_send") return { changes: [], seq: null };
      sends.add(id);
      attempts++;
      if (!online) return null;
      deliveries++;
      return { changes: [], seq: null, sentDraftId: "delivered" };
    });
    await press(page);
    await page.reload();
    await undo(page).waitFor({ timeout: 3000 });
    expect(attempts).toBe(0);
    await expect.poll(() => attempts, { timeout: 8000 }).toBe(1);
    expect(creates).toBe(0);
    const other = await context.newPage();
    await other.goto(origin + "#/drafts");
    await other.locator(".drafts-empty").waitFor({ timeout: 5000 });
    expect(creates).toBe(0);
    await page.reload();
    await page.evaluate(() => (window as unknown as { collect: () => void }).collect());
    await page.waitForFunction(
      () => (window as unknown as { engine: OhmailEngine }).engine.waitingSends().length === 1,
    );
    online = true;
    await page.evaluate(() => {
      window.dispatchEvent(new Event("online"));
    });
    await expect.poll(() => deliveries, { timeout: 8000 }).toBe(1);
    await other.reload();
    await other.locator(".drafts-empty").waitFor({ timeout: 5000 });
    expect({ deliveries, creates, keys: sends.size }).toEqual({ deliveries: 1, creates: 0, keys: 1 });
  } finally {
    await context.close();
  }
}, 35000);

it.each(["Chromium", "WebKit", "desktop"])(
  "sends once on leaving the desktop window or backgrounding a touch screen in %s",
  async (surface) => {
    const desktop = surface === "desktop";
    const client = surface === "WebKit" ? await webkit.launch() : browser;
    const { page, context } = await open(client, !desktop);
    let sends = 0;
    let creates = 0;
    try {
      if (desktop) await page.addInitScript(() => sessionStorage.setItem("desktop", "yes"));
      await context.exposeFunction("submit", (m: EngineMutation) => {
        if (m.kind === "mail_send") sends++;
        if (m.kind === "draft_save" && !m.draftId) creates++;
        return { changes: [], seq: null, sentDraftId: "delivered" };
      });
      await press(page);
      expect(sends).toBe(0);
      // Typing that took longer than the autosave's two seconds made its draft before the press; what counts is after it.
      creates = 0;
      if (desktop) await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      else {
        expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
          document.dispatchEvent(new Event("visibilitychange"));
        });
      }
      await page.waitForTimeout(1500);
      expect(sends).toBe(1);
      await page.waitForTimeout(4000);
      expect({ sends, creates }).toEqual({ sends: 1, creates: 0 });
    } finally {
      await context.close();
      if (client !== browser) await client.close();
    }
  },
  30000,
);
function walk(name: string, run: (page: Page, desktop: boolean, width: number) => Promise<void>) {
  for (const engine of [chromium, webkit]) {
    for (const [surface, width] of [
      ["web", 1024],
      ["desktop", 1440],
      ["phone", 390],
    ] as const) {
      it(`${name} on ${surface} in ${engine.name()}`, async () => {
        const instance = engine === chromium ? browser : await engine.launch();
        const { page, context } = await open(instance, false, width);
        page.setDefaultTimeout(6000);
        try {
          await run(page, surface === "desktop", width);
        } finally {
          await context.close();
          if (instance !== browser) await instance.close();
        }
      }, 30000);
    }
  }
}

walk("reload leaves the temporary letter behind", async (page, desktop) => {
  let deliveries = 0;
  const message = storeMessage(1, new Date().toISOString(), { mailboxId: "primary" });
  await page.addInitScript((entity) => {
    Object.assign(window, {
      seed: [{ type: "message", op: "create", seq: 1, updatedAt: entity.updatedAt, id: entity.id, entity }],
    });
  }, message);
  await page.exposeFunction("submit", (m: EngineMutation) => {
    if (m.kind === "mail_send") deliveries++;
    return { changes: [], seq: null, sentDraftId: "delivered" };
  });
  await press(page, false, desktop);
  await page.locator("[data-read-column]").waitFor();
  await page.reload();
  await undo(page).waitFor();
  await expect.poll(() => deliveries, { timeout: 12000 }).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { lookups: string[] }).lookups.length)).toBe(0);
  expect(await page.evaluate(() => location.hash.includes("/m/"))).toBe(false);
});

walk("one row during the first save", async (page, desktop, width) => {
  await page.addInitScript((subject) => {
    const date = new Date().toISOString();
    const entity = {
      id: "other",
      mailboxId: "primary",
      subject,
      body: "",
      to: [{ name: "", address: ["friend", "example.test"].join("@") }],
      cc: [],
      bcc: [],
      status: "draft",
      createdAt: date,
      updatedAt: date,
    };
    Object.assign(window, {
      seed: [{ op: "create", type: "draft", id: entity.id, seq: 1, updatedAt: date, entity }],
    });
  }, subject);
  let saves = 0;
  let confirm!: () => void;
  const held = new Promise<void>((resolve) => {
    confirm = resolve;
  });
  await page.exposeFunction("submit", async (m: EngineMutation) => {
    if (m.kind !== "draft_save") return { changes: [], seq: null };
    saves++;
    await held;
    const date = new Date().toISOString();
    const entity = { ...m, id: "saved", status: "draft", createdAt: date, updatedAt: date };
    return {
      changes: [{ op: "create", type: "draft", id: entity.id, entity, seq: 2, updatedAt: date }],
      seq: 2,
      entityId: entity.id,
    };
  });
  try {
    await write(page, desktop);
    await page.context().setOffline(true);
    await expect.poll(() => saves, { timeout: 8000 }).toBe(1);
    await page.context().setOffline(false);
    const rows = page.locator(".oh-row").filter({ hasText: subject });
    if (width !== 390) {
      await rows.first().waitFor();
      expect(await rows.count()).toBe(2);
      expect(await rows.first().getAttribute("data-open")).not.toBeNull();
    }
    confirm();
    if (width === 390) await page.goto(origin + "#/drafts");
    await page.locator('[data-id="saved"]').first().waitFor();
    expect(await rows.count()).toBe(2);
    if (width !== 390)
      await page.evaluate(() => {
        location.hash = "#/drafts";
      });
    await page
      .locator('.dr-row[data-id="saved"]')
      .getByRole("button", { name: "Discard", exact: true })
      .click();
    await expect.poll(() => rows.count()).toBe(1);
    expect(await page.locator('.dr-row[data-id="other"]').count()).toBe(1);
  } finally {
    confirm();
  }
});

walk("scheduled subjects remain visible beside Cancel", async (page, desktop) => {
  await page.addInitScript(() => {
    const date = new Date().toISOString();
    const sendAt = new Date(Date.now() + 86400000).toISOString();
    Object.assign(window, {
      seed: ["Workshop plans", "Workshop notes"].map((subject, index) => ({
        op: "create",
        type: "draft",
        id: subject,
        seq: index + 1,
        updatedAt: date,
        entity: {
          id: subject,
          mailboxId: "primary",
          subject,
          body: "",
          to: [{ name: "Sam", address: ["sam", "example.test"].join("@") }],
          cc: [],
          bcc: [],
          status: "scheduled",
          createdAt: date,
          updatedAt: date,
          sendAt,
        },
      })),
    });
  });
  await page.goto(origin + (desktop ? "?desktop" : "") + "#/drafts");
  const rows = page.locator(".dr-scheduled .oh-row-slot");
  await rows.first().waitFor();
  expect(await rows.count()).toBe(2);
  for (const title of ["Workshop plans", "Workshop notes"]) {
    const row = rows.filter({ hasText: title });
    const shown = row.getByText(title, { exact: true });
    expect(await shown.isVisible()).toBe(true);
    expect(await shown.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), "whole").toBe(true);
    // The time stands beside the name; its verb is spoken.
    const time = row.locator(".oh-row-when");
    expect(await time.isVisible()).toBe(true);
    const clock = await time.textContent();
    expect(clock).toMatch(/\d{2}:\d{2}$/);
    expect(await row.getByRole("button", { name: title }).getAttribute("aria-description")).toBe(
      `Sends ${clock}`,
    );
    expect(await row.getByRole("button", { name: "Cancel send" }).isVisible()).toBe(true);
    expect(await row.evaluate((node) => node.scrollHeight <= node.clientHeight + 1)).toBe(true);
  }
});

it.each(["Chromium", "WebKit"])("no line of a draft runs under its button on a phone, in %s", async (name) => {
  const client = name === "Chromium" ? browser : await webkit.launch();
  const covered: string[] = [];
  try {
    for (const width of [390, 344])
      for (const language of ["", "?german"]) {
        const context = await client.newContext({ viewport: { width, height: 844 }, hasTouch: true });
        try {
          await context.route(origin + "**", (route) => route.fulfill({ contentType: "text/html", body: html }));
          const page = await context.newPage();
          await page.exposeFunction("submit", () => ({ changes: [], seq: null }));
          await page.addInitScript(() => {
            const date = new Date().toISOString();
            const words = "Rooms, times and names for the whole spring, with everybody who said they would come along";
            const row = (id: string, status: string, body: string) => ({
              op: "create",
              type: "draft",
              id,
              seq: 1,
              updatedAt: date,
              entity: {
                id,
                mailboxId: "primary",
                subject: words,
                body,
                to: [{ name: "Sam", address: ["sam", "example.test"].join("@") }],
                cc: [],
                bcc: [],
                status,
                createdAt: date,
                updatedAt: date,
                ...(status === "scheduled" ? { sendAt: new Date(Date.now() + 86400000).toISOString() } : {}),
              },
            });
            Object.assign(window, {
              seed: [
                row("scheduled, no text", "scheduled", ""),
                row("scheduled, text", "scheduled", words),
                row("draft, no text", "draft", ""),
                row("draft, text", "draft", words),
              ],
            });
          });
          await page.goto(origin + language + "#/drafts");
          await page.locator('[data-id="draft, text"]').first().waitFor();
          for (const size of [1, 1.5]) {
            await page.evaluate((zoom) => {
              document.documentElement.style.zoom = String(zoom);
              document.documentElement.style.setProperty("--ui-zoom", String(zoom));
            }, size);
            const found = await page.locator(".oh-row-slot:has(> .oh-row-verb)").evaluateAll((slots, size) => {
              if (slots.length !== 4) return [`${slots.length} rows`];
              return slots.flatMap((slot) => {
                const button = slot.querySelector(":scope > .oh-row-verb")!.getBoundingClientRect();
                return [".oh-row-subject", ".oh-row-preview"].flatMap((part) => {
                  const line = slot.querySelector(part);
                  if (!line) return [];
                  const box = line.getBoundingClientRect();
                  const end = box.right - parseFloat(getComputedStyle(line).paddingRight) * size;
                  const beside = Math.min(box.bottom, button.bottom) - Math.max(box.top, button.top) > 1;
                  const id = slot.closest("[data-id]")?.getAttribute("data-id") ?? slot.querySelector("[data-id]")?.getAttribute("data-id");
                  if (beside && end > button.left) return [`${id} ${part} is covered`];
                  return end - box.left < 40 * size ? [`${id} ${part} has no room`] : [];
                });
              });
            }, size);
            covered.push(...found.map((what) => `${width} ${language || "english"} ${size}: ${what}`));
          }
        } finally {
          await context.close();
        }
      }
  } finally {
    if (client !== browser) await client.close();
  }
  expect(covered).toEqual([]);
}, 60000);

it.each([
  ["Chromium", 11],
  ["WebKit", 30],
  ["Chromium", 30],
  ["WebKit", 11],
  ["Chromium", 2],
  ["WebKit", 2],
] as const)(
  "recovers a closed window’s send after reopening in %s after %i minutes",
  async (name, minutes) => {
    const client = name === "WebKit" ? await webkit.launch() : browser;
    const { page, context } = await open(client);
    const sends: string[] = [];
    const submit = (m: EngineMutation, id: string) => {
      if (m.kind === "mail_send") sends.push(id);
      return { changes: [], seq: null, entityId: "saved", sentDraftId: "delivered" };
    };
    try {
      await context.exposeFunction("submit", submit);
      await press(page);
      const original = await page.evaluate(
        () => (window as unknown as { engine: OhmailEngine }).engine.waitingSends()[0]!.key,
      );
      await page.close();
      const storageState = await context.storageState({ indexedDB: true });
      await context.close();
      const next = await client.newContext({
        storageState,
        ...(minutes === 11 ? { viewport: { width: 390, height: 840 }, hasTouch: true } : {}),
        reducedMotion: "reduce",
      });
      try {
        await next.route(origin + "**", (route) => route.fulfill({ contentType: "text/html", body: html }));
        await next.exposeFunction("submit", submit);
        await next.addInitScript((ms) => sessionStorage.setItem("elapsed", String(ms)), minutes * 60000);
        const tab = await next.newPage();
        await tab.goto(origin + "#/ohbox");
        tab.setDefaultTimeout(4500);
        if (minutes !== 2) {
          await tab.getByText("A message was not sent").first().waitFor();
          expect(sends).toHaveLength(0);
          await tab.getByRole("button", { name: "Show it", exact: true }).click();
          const dialog = tab.getByRole("dialog");
          await dialog.getByRole("button", { name: "Edit", exact: true }).waitFor();
          await dialog.getByRole("button", { name: "Discard", exact: true }).waitFor();
          await dialog.getByRole("button", { name: "Send", exact: true }).click();
        }
        await expect.poll(() => sends.length, { timeout: 4500 }).toBe(1);
        expect(sends[0] === original).toBe(true);
        await tab.goto(origin + "#/drafts");
        await tab.locator('.drafts-empty, [role="list"][aria-label="Drafts"]').first().waitFor();
        expect(await tab.getByText(subject, { exact: true }).count()).toBe(0);
        expect(sends).toHaveLength(1);
      } finally {
        await next.close();
      }
    } finally {
      await context.close();
      if (client !== browser) await client.close();
    }
  },
  30000,
);
