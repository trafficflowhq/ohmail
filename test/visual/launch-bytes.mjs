// Run after production builds of web, desktop and the two phone pages (ohmail/ and ohcal/).
// node test/visual/launch-bytes.mjs --control ../control --out launch.json --budget
// node test/visual/launch-bytes.mjs --budget launch.json
import { createServer, request } from "node:http";
import { once } from "node:events";
import { readFileSync, existsSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { loadavg, tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { world, now } from "./world.mjs";
import { desktopBridge, start } from "./bench.mjs";

function phoneBridge(app) {
  const listeners = new Set();
  const config = {
    app,
    language: "en",
    other: "here",
    scope: "p" + "a".repeat(32),
    accountId: "studio",
    setting: "managed",
    os: "android",
    build: { version: "2.0.0", commit: "abc" },
    place: null,
    oldCopy: "absent",
    notifications: "default",
    notices: [],
    facts: {
      posture: { folds: [], hasFold: false },
      insets: { top: 0, right: 0, bottom: 0, left: 0 },
      keyboard: { height: 0 },
      online: true,
    },
  };
  window.ohmailShell = {
    async postMessage(raw) {
      const { id, epoch, kind, path } = JSON.parse(raw);
      let result =
        {
          config,
          kept: { words: [], refused: [] },
          keptRows: { rows: [] },
          keep: { kept: true },
          keepRows: { kept: true },
        }[kind] ?? {};
      if (kind === "http") {
        const { status, json } = await window.answer(path);
        result = {
          status,
          headers: [
            ["content-type", "application/json"],
            ["x-ohmail-account", "studio"],
          ],
          body: { as: "text", text: JSON.stringify(json) },
        };
      }
      const data = JSON.stringify({ id, epoch, ok: true, ...result });
      setTimeout(() => listeners.forEach((fn) => fn({ data })), 0);
    },
    addEventListener(_, fn) {
      listeners.add(fn);
    },
    removeEventListener(_, fn) {
      listeners.delete(fn);
    },
  };
}

function fixture() {
  const model = world("en", false);
  function answer(path) {
    const base = path.split("?")[0];
    if (base === "/auth/refresh") return { status: 204, json: {} };
    const json = model(
      path.replace("/calendar/sync", "/sync").replace("/calendar/setup", "/calendar/connect"),
    );
    if (base === "/calendar/sync/snapshot")
      json.changes = json.changes.filter((row) => row.type.startsWith("calendar") || row.type === "settings");
    if (base === "/calendar/sync") json.changes = { creates: [], updates: [], moves: [], deletes: [] };
    if (base === "/sync" && path.includes("cursor=") && json)
      json.changes = { creates: [], updates: [], moves: [], deletes: [] };

    return json ? { status: 200, json } : { status: 404, json: { error: { code: "not_found" } } };
  }
  return answer;
}

// Route interception disables the browser HTTP cache. Serve the fixture over
// loopback instead so that the second visit can reuse the first visit's files.
export async function hostServer(host, tree) {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => name !== "TF_BOOTSTRAP" && !name.startsWith("TF_SYNC_WAIT_"),
    ),
  );
  const web = host === "web" ? await start("web", tree, environment) : null;
  const answer = fixture();
  const root = resolve(tree, host === "desktop" ? "apps/desktop/dist" : host.slice(6));
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (web) {
      if (path.startsWith("/api/")) {
        const { status, json } = answer(req.url.slice(4));
        res
          .writeHead(status, {
            "Content-Type": "application/json",
            "X-Ohmail-Account": "studio",
            "Cache-Control": "no-store",
          })
          .end(JSON.stringify(json));
        return;
      }
      const upstream = request(
        web.origin,
        { method: req.method, path: req.url, headers: req.headers },
        (reply) => {
          res.writeHead(reply.statusCode, reply.headers);
          reply.pipe(res);
        },
      );
      upstream.on("error", () => res.writeHead(502).end());
      req.pipe(upstream);
      return;
    }
    const file = resolve(root, "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(root + sep) || !existsSync(file)) return res.writeHead(404).end();
    const mime = {
      html: "text/html",
      js: "text/javascript",
      css: "text/css",
      woff2: "font/woff2",
      svg: "image/svg+xml",
      png: "image/png",
    };
    res
      .writeHead(200, { "content-type": mime[file.split(".").pop()] ?? "application/octet-stream" })
      .end(readFileSync(file));
  });
  server.listen(0, "localhost");
  await once(server, "listening");
  return {
    origin: "http://localhost:" + server.address().port,
    close: () => {
      server.close();
      server.closeAllConnections();
      web?.close();
    },
  };
}
export async function open(browser, origin, host, worker = false) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: "Europe/Zurich",
    locale: "en",
    serviceWorkers: worker ? "allow" : "block",
  });
  await page.addInitScript((stamp) => {
    const NativeDate = Date;
    const start = performance.now();
    window.Date = class extends NativeDate {
      static now() {
        return Math.floor(stamp + performance.now() - start);
      }
      constructor(...args) {
        super(...(args.length ? args : [Date.now()]));
      }
    };
    performance.setResourceTimingBufferSize(2000);
    window.addEventListener("ohmailListUsable", () => { window.listUsable ??= performance.now(); }, { once: true });
    const debug = console.debug;
    console.debug = (name, value, ...rest) => {
      if (name === "ui_vitals") window.listUsable ??= value?.listUsableMs;
      debug(name, value, ...rest);
    };
  }, now);
  await page.addInitScript(() => {
    localStorage.setItem("ohmail.locale", "en");
    for (const name of ["savedList", "bodiesAfterList", "shellCache"])
      localStorage.setItem("ohmail.switch." + name, "off");
  });
  if (host === "web") {
    await page
      .context()
      .addCookies(
        ["session", "csrf", "resume", "owner"].map((name) => ({
          url: origin.replace(/^http:/, "https:"),
          name: "__Host-tf_" + name,
          httpOnly: name === "session" || name === "resume",
          sameSite: name === "resume" ? "Lax" : "Strict",
          value: name === "owner" ? "studio" : name === "resume" ? "1" : "fixture".repeat(6),
        })),
      );
  } else {
    await page.exposeFunction("answer", fixture());
    if (host === "desktop") {
      await page.addInitScript(desktopBridge, true);
    } else await page.addInitScript(phoneBridge, host.slice(6));
  }
  page.on("pageerror", (e) => console.log("exception", e.name));
  return page;
}
export async function sample(page, host, origin) {
  await page.goto(origin + (host.startsWith("phone-") ? "/index.html?epoch=one" : "/"), {
    waitUntil: "commit",
  });
  const cal = host === "phone-ohcal";
  await page.waitForFunction(
    ({cal, phone}) =>
      (phone || window.listUsable != null) &&
      [...document.querySelectorAll(cal ? ".cal-body-view" : ".ob-list")].some(
        (e) => e.textContent.includes("Workshop") && e.offsetHeight > 0,
      ),
    { cal, phone: host.startsWith("phone-") },
    { timeout: 30000 },
  );
  return page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const visible = performance.now();
    const list = window.listUsable ?? visible;
    // Count work started by the usable list, independent of how long the
    // runner takes to inspect it. Standalone phone views can lack the mark.

    const scripts = performance
      .getEntriesByType("resource")
      .filter(
        (e) => e.startTime <= list && new URL(e.name).pathname.endsWith(".js"),
      )
      .map((e) => ({ decoded: e.decodedBodySize, encoded: e.encodedBodySize }));
    return {
      list,
      visible,
      mark: window.listUsable != null,
      files: scripts.length,
      largest: Math.max(...scripts.map((e) => e.decoded)),
      decoded: scripts.reduce((s, e) => s + e.decoded, 0),
      encoded: scripts.reduce((s, e) => s + e.encoded, 0),
    };
  });
}
const hosts = ["web", "desktop", "phone-ohmail", "phone-ohcal"];
export function checkBudget(rows) {
  const { budgets } = JSON.parse(readFileSync(new URL("../contracts/perf-budgets.json", import.meta.url)))
    .surfaces.launchJs;
  const candidates = (rows.launch ?? rows).filter((r) => r.variant === "candidate");
  if (!candidates.length) throw Error("Missing candidate");
  for (const { host, decoded } of candidates) {
    if (
      !hosts.includes(host) ||
      !Number.isSafeInteger(decoded) ||
      !(decoded > 0) ||
      !(decoded <= Math.round(budgets[host].ceilingKb * 1000))
    )
      throw Error("Launch budget failed for " + host + " at " + decoded + " decoded bytes");
  }
}
async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      control: { type: "string" },
      host: { type: "string" },
      runs: { type: "string", default: "30" },
      out: { type: "string", default: "launch.json" },
      budget: { type: "boolean" },
      "build-phones": { type: "boolean" },
    },
  });
  if (values.budget && positionals.length)
    return checkBudget(JSON.parse(readFileSync(positionals[0] === "-" ? 0 : positionals[0], "utf8")));
  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1) throw Error("Invalid run count");
  const rows = [];
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ args: ["--disable-background-networking"] });
  const phones = values["build-phones"] ? mkdtempSync(resolve(tmpdir(), "launch-phones-")) : null;
  try {
    // Bound the total queue across hosts, including retries on a busy runner.
    let waits = 20;
    let repeats = 2;
    for (const host of values.host ? [values.host] : hosts) {
      if (!hosts.includes(host)) throw Error("Unknown host");
      const servers = [];
      try {
        if (values.control) servers.push({ variant: "control", ...(await hostServer(host, values.control)) });
        const phone = phones && host.startsWith("phone-");
        if (phone) {
          const { buildShell } = await import("../../apps/mobile/scripts/build-shell.mjs");
          const app = host.slice(6);
          await buildShell({ out: resolve(phones, app), app });
        }
        servers.push({ variant: "candidate", ...(await hostServer(host, phone ? phones : ".")) });
        for (let run = 1; run <= runs; run++) {
          const pair = [];
          for (const { origin, variant } of servers) {
            while (loadavg()[0] >= 16 && waits > 0) {
              waits--;
              await delay(3000);
            }
            const page = await open(browser, origin, host);
            try {
              for (const visit of ["cold", "warm"]) {
                const load = loadavg()[0];
                const result = await sample(page, host, origin);
                if (!result.decoded || !result.encoded) throw Error("No script bytes reported for " + host);
                pair.push({ host, variant, run, visit, load, ...result });
              }
            } finally {
              await page.close();
            }
          }
          if (repeats > 0 && (loadavg()[0] >= 24 || pair.some((row) => row.load >= 24))) {
            repeats--;
            run--;
            continue;
          }
          rows.push(...pair);
          writeFileSync(values.out, JSON.stringify(rows, null, 2));
          console.log(host, run, ...pair.map((r) => r.decoded));
          servers.reverse();
        }
      } finally {
        for (const server of servers) server.close();
      }
    }
  } finally {
    if (phones) rmSync(phones, { recursive: true, force: true });
    await browser.close();
  }
  if (values.budget) checkBudget(rows);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
