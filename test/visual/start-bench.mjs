// Run from a built checkout. The default comparison is the warm web reload.
// --decisions runs the warm comparison, the large mailbox and the CPU slowdown.
// --matrix expands all dimensions. --runs, --size, --boxes, --width, --lang,
// --network, --cpu, --condition, --surface and --out select a smaller run.
// --admit-now records a blocked cell immediately when the host is busy.
// --switch savedList|bodiesAfterList|both|all rotates arms with off and optionally
// --base-app (a second web build with the same performance probes).
// --handoff compares the whole scrolled viewport outside timing.
import { execFileSync } from "node:child_process";
import { access, mkdir, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

import { openPage, start } from "./bench.mjs";
import { world } from "./world.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) =>
  args.includes("--" + name) ? args[args.indexOf("--" + name) + 1] : fallback;
const output = resolve(option("out", "build/start"));
const matrix = args.includes("--matrix");
const build = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const choice = option("switch", "both");
const trials = ["savedList", "bodiesAfterList", "both"];
if (![...trials, "all"].includes(choice)) throw Error("Invalid switch");
const baseApp = option("base-app");
const arms = [...(baseApp ? ["base"] : []), "off", ...(choice === "all" ? trials : [choice])];
function switches(arm) {
  for (const name of ["savedList", "bodiesAfterList"])
    localStorage.setItem("ohmail.switch." + name, arm === name || arm === "both" ? "on" : "off");
}
const dimensions = {
  scenario: ["arrival", "press", "scrolled", "yesterday"],
  size: [5000, 80000, 25000, 0],
  boxes: [1, 8],
  width: [1440, 390],
  lang: ["en", "de"],
  condition: ["reload", "process", "cold"],
  network: ["local", "roundtrip", "mobile"],
  cpu: [1, 4],
  surface: ["web", "desktop"],
};
function* cells(fields = Object.entries(dimensions), cell = {}) {
  if (!fields.length) {
    yield cell;
    return;
  }
  const [[key, values], ...rest] = fields;
  const wanted = option(key, matrix ? null : String(values[0]));
  if (wanted !== null && !values.some((v) => String(v) === wanted)) throw Error("Invalid " + key);
  for (const value of values)
    if (wanted === null || wanted === String(value)) yield* cells(rest, { ...cell, [key]: value });
}
function* selectedCells() {
  for (const cell of cells()) {
    yield cell;
    if (args.includes("--decisions")) {
      yield { ...cell, size: 80000 };
      yield { ...cell, cpu: 4 };
      yield { ...cell, network: "roundtrip" };
      yield { ...cell, network: "mobile" };
      for (const scenario of dimensions.scenario.slice(1)) yield { ...cell, scenario };
    }
  }
}

async function blocked() {
  return (
    loadavg()[0] >= 16 ||
    (option("quiet") &&
      (await access(option("quiet")).then(
        () => true,
        () => false,
      )))
  );
}
async function underLimit() {
  while (await blocked()) await pause(5000);
}
function fixture({ size, boxes, lang, scenario }) {
  const now = Date.now() - 60000;
  const model = world(lang, false);
  const mailbox = model("/mailboxes").items[0];
  const items = Array.from({ length: boxes }, (_, i) =>
    i ? { ...mailbox, id: "box-" + i, address: "box-" + i + "@mail.example" } : mailbox,
  );
  const base = model("/sync/snapshot");
  const changes = base.changes.filter(
    (row) => !["message", "message_state", "screener_suggestion", "rule"].includes(row.type),
  );
  const template = model("/messages/ohbox");
  const rule = base.changes.find((row) => row.type === "rule" && row.id === "file-ohbox");
  if (rule) changes.push(rule);
  const letters = [];
  const others = Array.from({ length: 3 }, (_, i) => ({
    name: "Workshop guest " + i,
    address: "guest-" + i + "@mail.example",
  }));
  if (boxes > 1 && rule)
    for (const person of others) {
      const id = "file-" + changes.length;
      changes.push({ ...rule, id, entity: { ...rule.entity, id, match: person.address } });
    }
  const body = (id) => ({
    ...model("/messages/bodies").items[0],
    messageId: id,
    text: "Workshop notes. The room is ready for the exhibition.",
  });
  for (let i = 0; i < size; i++) {
    const id = "letter-" + i;
    const entity = {
      ...template,
      id,
      mailboxId: items[i % boxes].id,
      labels: boxes > 1 ? ["exhibition"] : [],
      ...(boxes > 1 && {
        unread: i < 12,
        hasAttachments: true,
        attachmentCount: 1,
        senderCheck: { reason: "impersonation", brand: "Workshop", domainShared: false },
        ...(i >= 8 && i < 12 && { threadId: "exhibition-thread", from: others[i - 8] ?? template.from }),
      }),
      subject: "Workshop " + i,
      date: new Date(now - 60000 * i).toISOString(),
    };
    letters.push(entity);
    changes.push({ type: "message", id, entity, op: "create", updatedAt: entity.date });
  }
  changes.forEach((row, index) => {
    row.seq = index + 1;
  });
  const cursor = Buffer.from(String(changes.length)).toString("base64url");
  const bodies = letters.slice(0, 1000).map((row) => body(row.id));
  const delivery = {
    ...letters[0],
    id: "incoming",
    subject: "Fresh delivery",
    date: new Date().toISOString(),
  };
  const next = Buffer.from(String(changes.length + 1)).toString("base64url");
  return {
    measuring: false,
    delivered: false,
    changes,
    warmRows: changes.length - Math.max(0, size - 5000),
    bodies,
    cursor,
    answer(url) {
      const path = url.pathname.slice(4);
      if (path === "/mailboxes") return { items };
      if (path === "/sync") {
        const creates = [];
        if (this.measuring && scenario === "arrival" && size && !this.delivered) {
          creates.push({
            type: "message",
            id: delivery.id,
            entity: delivery,
            op: "create",
            seq: changes.length + 1,
            updatedAt: delivery.date,
          });
          this.delivered = true;
        }
        return {
          ...model(path),
          cursor: this.delivered ? next : cursor,
          changes: { creates, updates: [], moves: [], deletes: [] },
        };
      }
      if (path === "/sync/snapshot") return { ...base, changes, asOfSeq: changes.length };
      if (path === "/messages/bodies")
        return { items: (url.searchParams.get("ids") ?? "").split(",").filter(Boolean).map(body) };
      if (path.startsWith("/messages/") && path.endsWith("/body")) return body(path.split("/")[2]);
      if (path === "/messages") return { items: letters.slice(0, 200), nextCursor: null, total: size };
      const reply = model(path);
      if (Array.isArray(reply?.mailboxes))
        return { ...reply, mailboxes: items.map((box) => ({ ...reply.mailboxes[0], ...box })) };
      return reply;
    },
  };
}

// A real, account-scoped mirror, populated before the measured navigation.
// Write in the browser in chunks so the largest fixture never crosses one protocol frame.
async function seed(page, origin, fixture, arm = "both") {
  await page.route(origin + "/seed", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto(origin + "/seed");
  await page.evaluate(switches, arm);
  await page.evaluate(async (cursor) => {
    localStorage.setItem("ohmail.ui.reader.subject:studio:mailbox-chip", "on");
    localStorage.setItem("ohmail.ui.reader.subject:studio:tags-enabled", "on");
    await new Promise((resolve, reject) => {
      const req = indexedDB.open("ohmail-mirror:studio", 1);
      req.onupgradeneeded = () => {
        for (const name of ["entities", "meta"]) req.result.createObjectStore(name);
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        window.seedDb = req.result;
        const tx = req.result.transaction(["meta", "entities"], "readwrite");
        tx.objectStore("entities").clear();
        const meta = tx.objectStore("meta");
        meta.clear();
        meta.put("studio", "__owner");
        meta.put(0, "__gen");
        meta.put(cursor, "cursor");
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      };
    });
  }, fixture.cursor);
  // An oversized warmup starts pruning while the next document opens. Let the
  // app save the real viewport first, then put the tail on disk before navigation.
  const rows = fixture.changes.slice(0, fixture.warmRows).concat(
    fixture.bodies.map((b) => ({
      type: "message_body",
      id: b.messageId,
      seq: 0,
      entity: { ...b, state: "ready" },
    })),
  );
  await insertRows(page, rows);
  await page.evaluate(() => window.seedDb.close());
}

async function insertRows(page, rows) {
  for (let i = 0; i < rows.length; i += 2000)
    await page.evaluate(
      (encoded) =>
        new Promise((resolve, reject) => {
          const part = JSON.parse(encoded);
          const tx = window.seedDb.transaction("entities", "readwrite");
          const store = tx.objectStore("entities");
          for (const { type, id, seq, entity } of part) {
            if (type === "message_body")
              entity.html =
                "<article><p>Workshop notes. " +
                id +
                "</p>" +
                '<section style="padding:12px"><p>Could you confirm opening hours before Thursday? We will deliver the signs, labels and mounting blocks by train.</p></section>'.repeat(
                  180,
                ) +
                "</article>";
            store.put({ type, id, seq, entity }, type + ":" + id);
          }
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
        }),
      JSON.stringify(rows.slice(i, i + 2000)),
    );
}

// Complete and verify the class outside the measured navigation. A real reload still
// includes the production window policy and its work on the newly opened mirror.
async function completeWarmMirror(page, fixture, scenario) {
  if (fixture.changes.length > fixture.warmRows) {
    // Leave the live app before importing the tail. Its periodic sync can prune a
    // partial import. Keep this profile and the real reload URL for measurement.
    const url = page.url();
    await page.goto(new URL("/seed", url).href);
    await page.evaluate((url) => history.replaceState(null, "", url), url);
  }
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open("ohmail-mirror:studio", 1);
        req.onsuccess = () => {
          window.seedDb = req.result;
          resolve();
        };
        req.onerror = () => reject(req.error);
      }),
  );
  try {
    await insertRows(page, fixture.changes.slice(fixture.warmRows));
    return await page.evaluate(
      (scenario) =>
        new Promise((resolve, reject) => {
          const tx = window.seedDb.transaction(
            ["entities", "meta"],
            scenario === "yesterday" ? "readwrite" : "readonly",
          );
          const entities = tx.objectStore("entities");
          const count = (prefix) => entities.count(IDBKeyRange.bound(prefix, prefix + "\uffff"));
          const rows = count("message:");
          const bodies = count("message_body:");
          const saved = tx.objectStore("meta").get("__startView");
          if (scenario === "yesterday")
            saved.onsuccess = () => {
              if (saved.result)
                tx.objectStore("meta").put(
                  { ...saved.result, savedAt: Date.now() - 86400000 },
                  "__startView",
                );
            };
          tx.oncomplete = () => {
            const view = saved.result;
            const details = view?.groups.flatMap((g) => g.rows) ?? [];
            resolve({
              rows: rows.result,
              bodies: bodies.result,
              viewport: !!view,
              anchor: view?.anchor?.id,
              scrolled: !!view && !view.atTop,
              decorations: ["mailbox", "senderCheck", "tag", "file", "squares", "peopleMore"].filter((k) =>
                details.some((row) => row[k]),
              ),
              counted: view?.groups.some((group) => group.heading && group.count),
            });
          };
          tx.onabort = () => reject(tx.error);
        }),
      scenario,
    );
  } finally {
    await page.evaluate(() => window.seedDb.close());
  }
}

function press() {
  const marks = new PerformanceObserver((list) => {
    const event =
      localStorage.getItem("ohmail.switch.savedList") === "on"
        ? "ohmail.savedListPainted"
        : "ohmail.listCommitted";
    const start = list.getEntries().find((e) => e.name === event);
    if (!start) return;
    marks.disconnect();
    setTimeout(
      () => {
        const row = document.querySelector('.oh-row[data-id="letter-0"]');
        if (row) {
          performance.mark("ohmail.press");
          const pointer = { bubbles: true, pointerType: "mouse", isPrimary: true };
          row.dispatchEvent(new PointerEvent("pointerdown", pointer));
          row.dispatchEvent(new PointerEvent("pointerup", pointer));
          row.click();
        }
      },
      Math.max(0, start.startTime + 50 - performance.now()),
    );
  });
  marks.observe({ type: "mark" });
}
function instrument(scenario) {
  if (scenario === "arrival" || scenario === "press") {
    const observer = new MutationObserver(() => {
      const el = document.querySelector(
        scenario === "arrival"
          ? '.oh-row[data-id="incoming"]'
          : '[data-conv-id="letter-0"][data-body-ready] [data-read-body]',
      );
      if (!el) return;
      requestAnimationFrame(() => {
        const box = el.getBoundingClientRect();
        if (
          !el.isConnected ||
          !box.height ||
          box.bottom <= 0 ||
          box.top >= innerHeight ||
          el.closest("[inert]")
        )
          return;
        if (
          scenario === "press" &&
          !el.textContent.includes("Workshop notes") &&
          !el.querySelector("iframe")?.contentDocument?.body?.textContent.includes("Workshop notes")
        )
          return;
        observer.disconnect();
        performance.mark(scenario === "press" ? "ohmail.letterText" : "ohmail.newMailVisible");
      });
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true });
  }
  window.ohmailStartupBench = true;
  performance.setResourceTimingBufferSize(5000);
  window.tasks = [];
  if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
    new PerformanceObserver((list) =>
      window.tasks.push(...list.getEntries().map((e) => e.startTime)),
    ).observe({ type: "longtask" });
  }
  window.bodyRequests = [];
  const fetch = window.fetch;
  window.fetch = function (input, ...args) {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname.endsWith("/bodies") || url.pathname.endsWith("/body")) {
      const ids = url.searchParams.get("ids")?.split(",") ?? [url.pathname.split("/").at(-2)];
      window.bodyRequests.push({ at: performance.now(), ids });
    }
    return fetch.call(this, input, ...args);
  };
}
async function open(browser, app, cell, fixture, state) {
  const { width, lang: language, surface } = cell;
  const { page } = await openPage(
    {
      newPage: (options) =>
        browser.newPage({
          ...options,
          storageState: state,
          reducedMotion: "no-preference",
          timezoneId: "Europe/Zurich",
          viewport: { width, height: width === 390 ? 844 : 900 },
        }),
    },
    { ...app, width, language, surface, fixedTime: false },
    "full",
  );
  page.setDefaultTimeout(Number(option("timeout", 45000)));
  await page.addInitScript(instrument, cell.scenario);
  if (surface === "web")
    await page.route(app.origin + "/api/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== app.origin) return route.abort();
      if (url.pathname.endsWith("/auth/refresh")) return route.fulfill({ status: 204 });
      const json = fixture.answer(url);
      if (json === undefined) return route.fallback();
      // A fulfilled route does not travel over the emulated network.
      if (fixture.measuring && cell.network !== "local")
        await pause(cell.network === "roundtrip" ? 80 : 150 + Buffer.byteLength(JSON.stringify(json)) / 200);
      return route.fulfill({ json, headers: { "X-Ohmail-Account": "studio" } });
    });
  return page;
}

async function settled(page) {
  await page.waitForFunction(() => performance.getEntriesByName("ohmail.settled").length > 0);
}
async function scroll(page) {
  await page.locator(".ob-list > .ob-scroll").evaluate((el) => {
    const row = el.querySelector('.oh-row[data-id="letter-6"]');
    if (!row) throw Error("No scroll anchor");
    el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top + 9;
  });
  await page.waitForTimeout(450);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
}
async function sample(app, cell, fixture, arm) {
  const saved = arm === "savedList" || arm === "both";
  const deferred = arm === "bodiesAfterList" || arm === "both";
  fixture.delivered = fixture.measuring = false;
  const { condition, surface, cpu, network } = cell;
  const warm = condition !== "cold";
  const { chromium } = await import("@playwright/test");
  const launch = () => chromium.launch({ args: ["--disable-background-networking"] });
  let browser = await launch();
  let page;
  let stage = "create";
  let seeded;
  try {
    page = await open(browser, app, cell, fixture);
    stage = "seed";
    const url = app.origin + "/#/ohbox";
    if (warm) {
      if (surface === "web") await seed(page, app.origin, fixture, arm);
      await page.goto(url);
      stage = "warmup";
      await settled(page);
      if (surface === "web") {
        if (cell.scenario === "scrolled" && cell.size) await scroll(page);
        stage = "verify mirror";
        seeded = await completeWarmMirror(page, fixture, cell.scenario);
        if (
          seeded.rows !== cell.size ||
          seeded.bodies !== Math.min(1000, cell.size) ||
          (saved && cell.size > 0 && (!seeded.viewport || (cell.scenario === "scrolled" && !seeded.scrolled)))
        )
          return { stage, seeded, failure: "incomplete warm fixture" };
      }
      if (condition === "process") {
        const state = await page.context().storageState({ indexedDB: true });
        await browser.close();
        browser = await launch();
        page = await open(browser, app, cell, fixture, state);
      }
    } else await page.addInitScript(switches, arm);
    if (cell.scenario === "press") await page.addInitScript(press);
    const client = await page.context().newCDPSession(page);
    await client.send("Performance.enable");
    await client.send("Emulation.setCPUThrottlingRate", { rate: cpu });
    await client.send("Network.enable");
    await client.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: network === "local" ? 0 : network === "roundtrip" ? 80 : 150,
      downloadThroughput: network === "mobile" ? 200000 : -1,
      uploadThroughput: network === "mobile" ? 93750 : -1,
    });
    const metrics = async () =>
      Object.fromEntries(
        (await client.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]),
      );
    // No final sync from the warmup document may consume the timed delivery.
    page.once("framenavigated", () => {
      fixture.measuring = true;
    });
    stage = "start";
    const before = await metrics();
    if (condition === "reload") await page.reload();
    else await page.goto(url);
    stage = "settle";
    await settled(page);
    stage = "post-list";
    await page.waitForFunction(
      () => performance.now() >= performance.getEntriesByName("ohmail.listUsable")[0]?.startTime + 5000,
    );
    const after = await metrics();
    const result = await page.evaluate(() => {
      const at = (name) => performance.getEntriesByName("ohmail." + name)[0]?.startTime;
      const origin = at("hostReady");
      const marks = Object.fromEntries(
        [
          "hostReady",
          "savedListPainted",
          "listCommitted",
          "handoffDone",
          "newMailVisible",
          "press",
          "firstAction",
          "letterText",
          "listUsable",
          "bodiesHydrated",
          "settled",
        ].map((k) => [k, at(k) == null || origin == null ? null : at(k) - (k === "hostReady" ? 0 : origin)]),
      );
      const entries = performance.getEntriesByType("resource");
      const js = entries.filter(
        (e) => e.initiatorType === "script" || new URL(e.name).pathname.endsWith(".js"),
      );
      return {
        ...marks,
        inputDelay:
          marks.press == null ? null : marks.press - (marks.savedListPainted ?? marks.listCommitted) - 50,
        pressToText: marks.letterText != null && marks.press != null ? marks.letterText - marks.press : null,
        afterTasks: window.tasks.filter((t) => t >= at("listUsable") && t < at("listUsable") + 5000).length,
        requests: entries.length + 1,
        decoded: js.reduce((n, e) => n + e.decodedBodySize, 0),
        encoded: js.reduce((n, e) => n + e.encodedBodySize, 0),
        longTasks: window.tasks.filter((t) => t < at("listUsable")).length,
        earlyValues: Number(at("firstBodyValue") < at("listUsable")),
        earlyBodies: window.bodyRequests.filter((r) => r.at < (at("bodiesHydrated") ?? at("listUsable")))
          .length,
        residentFetches: window.bodyRequests
          .flatMap((r) => r.ids)
          .filter((id) => /^letter-\d+$/.test(id) && Number(id.slice(7)) < 1000).length,
      };
    });
    if (!warm) result.residentFetches = 0;
    const missing = warm && cell.size && saved && surface === "web" && result.savedListPainted === null;
    const missingBodies = deferred && surface === "web" && result.bodiesHydrated === null;
    const expected = surface === "web" && cell.size && warm;
    // Preserve the original failure and resource window. A later delivery
    // distinguishes a delayed drain from one that never displayed the letter.
    if (expected && cell.scenario === "arrival" && result.newMailVisible == null) {
      result.sentInWindow = fixture.delivered;
      result.lateMailVisible = await page
        .waitForFunction(
          () => {
            const mail = performance.getEntriesByName("ohmail.newMailVisible")[0];
            const origin = performance.getEntriesByName("ohmail.hostReady")[0];
            return mail && origin && mail.startTime - origin.startTime;
          },
          null,
          { timeout: 20000 },
        )
        .then(
          (mark) => mark.jsonValue(),
          () => null,
        );
    }
    return {
      ...result,
      seeded,
      delivered: fixture.delivered,
      script: 1000 * (after.ScriptDuration - before.ScriptDuration),
      heap: after.JSHeapUsedSize,
      failure:
        expected && cell.scenario === "arrival" && result.newMailVisible == null
          ? "no delivery"
          : expected && cell.scenario === "press" && result.pressToText == null
            ? "no letter text"
            : expected && result.listCommitted == null
              ? "missing commit"
              : missing
                ? "missing saved paint"
                : missingBodies
                  ? "missing body mark"
                  : result.listUsable === null
                    ? "missing live mark"
                    : null,
    };
  } catch (error) {
    const failure = error.name === "TimeoutError" ? "timeout" : "run failed";
    const observed = await page
      ?.evaluate(() => ({
        // Keep early milestones for diagnosis, even if a later action timed out.
        marks: Object.fromEntries(
          ["hostReady", "savedListPainted", "listUsable", "bodiesHydrated", "settled", "firstAction"].map(
            (name) => [name, performance.getEntriesByName("ohmail." + name)[0]?.startTime ?? null],
          ),
        ),
        rows: document.querySelectorAll(".oh-row[data-id]").length,
        opened: location.hash.includes("letter-"),
        paint: document.querySelectorAll("[data-saved-list]").length,
      }))
      .catch(() => null);
    if (args.includes("--diagnose"))
      await page?.screenshot({ path: resolve(output, arm + ".png") }).catch(() => {});
    return { stage, seeded, observed, failure };
  } finally {
    await browser.close();
  }
}

// Separate from timing. Hold just the full-read completion, leaving the metadata read
// and both renderers untouched. Release it once for the pixel comparison and once for a press.
function holdHydration() {
  const ready = new Promise((resolve) => {
    window.releaseRead = resolve;
  });
  const read = IDBObjectStore.prototype.getAll;
  IDBObjectStore.prototype.getAll = function (...args) {
    const request = read.apply(this, args);
    // Delaying a request would deactivate the transaction before the cursor read.
    const tx = this.transaction;
    if (this.name === "entities" && tx.mode === "readonly" && !Object.hasOwn(tx, "oncomplete"))
      Object.defineProperty(tx, "oncomplete", {
        set(done) {
          tx.addEventListener("complete", (event) => ready.then(() => done.call(tx, event)));
        },
      });
    return request;
  };
}
async function checkHandoff(app, cell, fixture, theme, base) {
  const { chromium } = await import("@playwright/test");
  // Fully raster the viewport for deterministic edge coverage across scroll layers.
  const browser = await chromium.launch({
    args: ["--disable-gpu", "--disable-partial-raster", "--disable-threaded-scrolling"],
  });
  const name = [cell.width, cell.lang, theme].join("-");
  try {
    const page = await open(browser, app, cell, fixture);
    await page.emulateMedia({ colorScheme: theme });
    await seed(page, app.origin, fixture);
    await page.goto(app.origin + "/#/ohbox");
    await settled(page);
    await scroll(page);
    const seeded = await completeWarmMirror(page, fixture, "scrolled");
    if (!seeded.scrolled) throw Error("No saved scroll " + JSON.stringify(seeded));
    await page.addInitScript(holdHydration);
    await page.reload();
    const id = seeded.anchor;
    const held = page.locator('[data-saved-list] .oh-row[data-id="' + id + '"]');
    await held.waitFor({ state: "visible" });
    await page.evaluate(() => document.fonts.ready);

    const capture = async (row, suffix) => {
      const box = await row.boundingBox();
      const region = page.locator(
        suffix === "held" ? "[data-saved-list] .ob-scroll" : ".ob-list > .ob-scroll",
      );
      const png = await region.screenshot({
        animations: "disabled",
        path: resolve(output, name + "-" + suffix + ".png"),
      });
      return { box, png };
    };
    const preview = await capture(held, "held");
    await page.evaluate(() => window.releaseRead());
    await settled(page);
    const live = page.locator('.oh-row[data-id="' + id + '"]').first();
    await live.waitFor({ state: "visible" });
    const current = await capture(live, "live");
    const shift = current.box.y - preview.box.y;
    const identical = preview.png.equals(current.png);
    let baseIdentical;
    if (base) {
      const control = await open(browser, base, cell, fixture);
      await control.emulateMedia({ colorScheme: theme });
      await seed(control, base.origin, fixture, "off");
      await control.goto(base.origin + "/#/ohbox");
      await settled(control);
      await scroll(control);
      const png = await control.locator(".ob-list > .ob-scroll").screenshot({
        animations: "disabled",
        path: resolve(output, name + "-base.png"),
      });
      baseIdentical = png.equals(current.png);
      await control.close();
    }
    await page.reload();
    await held.click();
    await page.evaluate(() => window.releaseRead());
    const opened = await page
      .waitForFunction((id) => location.hash.includes(id), id)
      .then(
        () => true,
        () => false,
      );
    return { name, seeded, shift, identical, baseIdentical, opened };
  } finally {
    await browser.close();
  }
}

function stats(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return null;
  // Percentile bootstrap. Fixed stream so a sheet can be regenerated from its samples.
  let seed = 77;
  const rank = Math.ceil(0.95 * n) - 1;
  const estimates = Array.from(
    { length: 500 },
    () =>
      Array.from({ length: n }, () => {
        seed = (seed * 16807) % 2147483647;
        return sorted[Math.floor((n * seed) / 2147483647)];
      }).sort((a, b) => a - b)[rank],
  ).sort((a, b) => a - b);
  return n
    ? {
        interval: [estimates[12], estimates[487]],
        n,
        median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
        p95: sorted[Math.ceil(0.95 * n) - 1],
        worst: sorted.at(-1),
      }
    : null;
}
const reports = [];
const metrics = [
  "savedListPainted",
  "listCommitted",
  "handoffDone",
  "newMailVisible",
  "press",
  "inputDelay",
  "pressToText",
  "afterTasks",
  "listUsable",
  "bodiesHydrated",
  "firstAction",
  "settled",
  "decoded",
  "encoded",
  "requests",
  "longTasks",
  "script",
  "heap",
];
async function write() {
  await writeFile(
    output + "/start.json",
    JSON.stringify({ build, base: option("base-build"), reports }, null, 2),
  );
  const lines = [
    "# Startup measurements",
    "",
    build,
    "",
    "Times in milliseconds from host readiness. Each metric shows median / p95 / worst and a 95% bootstrap interval for p95. Press to text starts at the click.",
    "",
    "| Condition | Switches | n | Passed | Failed | Timeout | " + metrics.join(" | ") + " | Decision |",
    "|" + "---|".repeat(7 + metrics.length),
  ];
  for (const { cell, arm, summary, failures, timeouts, samples, decision } of reports) {
    const fmt = (s) =>
      s
        ? [s.median, s.p95, s.worst].map(Math.round).join(" / ") +
          " [" +
          s.interval.map(Math.round).join(", ") +
          "]"
        : "—";
    lines.push(
      "| " +
        [
          Object.values(cell).join(" "),
          arm,
          samples.length,
          samples.length - failures,
          failures,
          timeouts,
          ...metrics.map((key) => fmt(summary?.[key])),
          decision,
        ].join(" | ") +
        " |",
    );
  }
  await writeFile(output + "/start.md", lines.join("\n") + "\n");
}
await mkdir(output, { recursive: true });
if (args.includes("--handoff")) {
  const checks = [];
  await underLimit();
  const app = await start("web");
  const base = baseApp ? await start("web", baseApp) : null;
  try {
    for (const width of dimensions.width)
      for (const lang of dimensions.lang)
        for (const theme of ["light", "dark"]) {
          await underLimit();
          const cell = { surface: "web", size: 5000, boxes: 8, width, lang };
          const result = await checkHandoff(app, cell, fixture(cell), theme, base);
          checks.push(result);
          if (
            !result.identical ||
            result.baseIdentical === false ||
            result.shift !== 0 ||
            !result.opened ||
            result.seeded.decorations.length !== 6 ||
            !result.seeded.counted
          )
            process.exitCode = 1;
          await writeFile(resolve(output, "handoff.json"), JSON.stringify({ build, checks }, null, 2));
        }
  } finally {
    base?.close();
    app.close();
  }
} else
  for (const cell of selectedCells()) {
    if (cell.surface === "desktop" && (cell.size !== 5000 || cell.boxes !== 1)) continue;

    const deciding =
      cell.surface === "web" &&
      cell.scenario === "arrival" &&
      cell.condition === "reload" &&
      cell.size === 5000 &&
      cell.boxes === 1 &&
      cell.network === "local" &&
      cell.cpu === 1 &&
      cell.width === 1440 &&
      cell.lang === "en";
    const count = Number(option("runs", deciding ? 100 : 30));
    const groups = (cell.surface === "desktop" ? ["off"] : arms).map((arm) => ({
      cell: cell.surface === "desktop" ? { ...cell, size: 11, boxes: 3 } : cell,
      arm,
      candidate: trials.includes(arm),
      samples: [],
      discarded: 0,
      failures: 0,
      timeouts: 0,
      decision: "pending",
    }));
    reports.push(...groups);
    if (args.includes("--admit-now") && (await blocked())) {
      for (const group of groups) {
        group.admissionLoad = loadavg()[0];
        group.decision =
          "blocked (load " + group.admissionLoad.toFixed(2) + ", requires below 16 and a free host)";
      }
      await write();
      process.exitCode = 2;
      continue;
    }
    await underLimit();
    const app = await start(cell.surface);
    const base = baseApp && cell.surface === "web" ? await start("web", baseApp) : null;
    try {
      const fixtureData = fixture(cell);
      for (let run = 0; run < count; run++)
        for (const group of [...groups.slice(run % groups.length), ...groups.slice(0, run % groups.length)]) {
          for (;;) {
            await underLimit();
            const load = loadavg()[0];
            let peak = load;
            const watch = setInterval(() => {
              peak = Math.max(peak, loadavg()[0]);
            }, 1000);
            let result;
            try {
              result = await sample(group.arm === "base" ? base : app, cell, fixtureData, group.arm);
            } catch (error) {
              result = { failure: error.name === "TimeoutError" ? "timeout" : "run failed" };
            } finally {
              clearInterval(watch);
            }
            if (peak > 24 || loadavg()[0] > 24) {
              group.discarded++;
              continue;
            }
            if (result.failure && !group.failures)
              console.log(
                "First failure",
                group.arm,
                result.stage,
                result.failure,
                result.seeded,
                result.observed,
              );
            group.samples.push({ ...result, load, peak });
            break;
          }
          group.failures = group.samples.filter((s) => s.failure).length;
          group.successes = group.samples.length - group.failures;
          group.timeouts = group.samples.filter((s) => s.failure === "timeout").length;
          group.summary = Object.fromEntries(
            metrics.map((key) => [key, stats(group.samples.filter((s) => !s.failure).map((s) => s[key]))]),
          );
          group.decision =
            group.failures ||
            group.samples.some(
              (s) =>
                s.residentFetches ||
                (["both", "bodiesAfterList"].includes(group.arm) && (s.earlyBodies || s.earlyValues)),
            )
              ? "hold"
              : group.samples.length < (deciding ? 100 : 30)
                ? "incomplete"
                : !group.candidate
                  ? "control"
                  : group.summary.savedListPainted?.p95 > (cell.cpu === 4 ? 300 : 150) ||
                      (deciding && group.summary.listUsable?.p95 > 250)
                    ? "hold"
                    : "review";
          if (cell.size === 80000 && group.candidate) {
            const reference = reports.find(
              (r) =>
                r.arm === group.arm &&
                r.cell.size === 5000 &&
                Object.keys(cell).every((key) => key === "size" || r.cell[key] === cell[key]),
            )?.summary?.savedListPainted;
            if (reference && group.summary.savedListPainted) {
              group.growth = group.summary.savedListPainted.p95 - reference.p95;
              if (group.growth > 50) group.decision = "hold";
            }
          }
          if (group.candidate && (run === 0 || (run + 1) % 10 === 0)) {
            console.log(
              group.arm,
              cell.scenario,
              cell.network,
              cell.size,
              cell.cpu,
              run + 1,
              group.decision,
              group.failures,
              group.summary.savedListPainted?.p95,
              group.summary.listUsable?.p95,
            );
          }
          await write();
        }
    } finally {
      base?.close();
      app.close();
    }
  }
