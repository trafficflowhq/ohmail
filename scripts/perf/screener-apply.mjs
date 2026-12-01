#!/usr/bin/env node
/**
 * SCREENER APPLY HARNESS — how smooth the app stays while Apply files a long queue of suggested senders,
 * over a large local mirror. Local fixtures only: the page is `view-switch-entry.tsx` with `nw` waiting
 * senders that each carry a suggestion, served from loopback.
 *
 *   node scripts/perf/screener-apply.mjs build --out DIR [--tree ROOT] [--names]   (`--tree`: an older tree, as view-switch.mjs builds one)
 *   node scripts/perf/screener-apply.mjs run --dist DIR [--q "n=30000&nr=10000&nc=5000&demo=0&nw=220&nwh=4"]
 *       [--window 70000] [--viewport 1440x900]
 *
 * One run: open the Screener, press Apply N (and its confirm, when one is asked), then for `--window` ms press j every 300 ms (the
 * person jumping through messages meanwhile) and read every animation frame and long task. Reports the
 * frame intervals (median, p95, max), frames slower than 50 ms, long tasks (count, total, longest), and
 * how long a j press took to paint (median, p95, max). JSON on stdout.
 */
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "./view-switch.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};

function probe() {
  const w = window;
  w.__ap = { lt: [], frames: [], keys: [] };
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__ap.lt.push({ s: e.startTime, d: e.duration }); })
      .observe({ type: "longtask", buffered: false });
  } catch {}
  w.__ap.notifies = 0;
  w.__ap.stacks = {};
  w.__harness?.engine.subscribe(() => {
    w.__ap.notifies += 1;
    if (w.__apStacks) {
      const k = (new Error().stack ?? "").split("\n").slice(3, 9).map((l) => l.trim().split(" ")[1]).join("<");
      w.__ap.stacks[k] = (w.__ap.stacks[k] ?? 0) + 1;
    }
  });
  const tick = (t) => { w.__ap.frames.push(t); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  addEventListener("keydown", (e) => {
    if (e.key !== "j") return;
    const at = performance.now();
    requestAnimationFrame(() => requestAnimationFrame(() => { w.__ap.keys.push(performance.now() - at); }));
  }, { capture: true });
}

const q = (xs, p) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]);
};

async function run() {
  const dist = arg("dist");
  const query = arg("q", "n=30000&nr=10000&nc=5000&demo=0&nw=220&nwh=4");
  const windowMs = Number(arg("window", "70000"));
  const [vw, vh] = arg("viewport", "1440x900").split("x").map(Number);
  const { chromium } = createRequire(join(ROOT, "package.json"))("playwright");
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
  const srv = createServer((req, res) => {
    let p = new URL(req.url, "http://x").pathname;
    if (p === "/") p = "/index.html";
    try {
      const body = readFileSync(join(dist, p));
      res.writeHead(200, { "content-type": types[extname(p)] ?? "application/octet-stream" });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: vw, height: vh } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
  const t0 = Date.now();
  await page.goto(`http://127.0.0.1:${srv.address().port}/?${query}#/screener`);
  const apply = page.getByRole("group", { name: "Act on all waiting senders" }).getByRole("button", { name: /^Apply \d+$/ });
  await apply.waitFor({ timeout: 180000 });
  const bootMs = Date.now() - t0;
  await page.waitForTimeout(3000);
  const label = await apply.textContent();
  if (argv.includes("--stacks")) await page.evaluate(() => { window.__apStacks = true; });
  await page.evaluate(probe);
  await page.waitForTimeout(500);
  await apply.click();
  // The confirm is asked only where the press also sends unsubscribe requests.
  const confirm = page.getByRole("button", { name: /^Apply \d+ suggestions?$/ });
  if (await confirm.isVisible({ timeout: 300 }).catch(() => false)) await confirm.click();
  const start = await page.evaluate(() => performance.now());
  // `--profile FILE` keeps a CPU profile of the first 20 s of the run (a `--names` build reads best).
  const profile = arg("profile");
  const cdp = profile ? await page.context().newCDPSession(page) : null;
  if (cdp) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.start"); }
  const stopProfile = cdp ? setTimeout(async () => {
    const { profile: p } = await cdp.send("Profiler.stop");
    (await import("node:fs")).writeFileSync(profile, JSON.stringify(p));
  }, Number(arg("profileMs", "20000"))) : null;
  const until = Date.now() + windowMs;
  while (Date.now() < until) {
    await page.keyboard.press("j");
    await page.waitForTimeout(300);
  }
  if (stopProfile) await new Promise((r) => setTimeout(r, 500));
  const res = await page.evaluate((start) => {
    const { frames, lt, keys } = window.__ap;
    const gaps = [];
    for (let i = 1; i < frames.length; i++) if (frames[i - 1] >= start) gaps.push(frames[i] - frames[i - 1]);
    const longs = lt.filter((x) => x.s >= start).map((x) => x.d);
    return { gaps, longs, keys, notifies: window.__ap.notifies, stacks: window.__ap.stacks };
  }, start);
  const left = await page.getByRole("group", { name: "Act on all waiting senders" }).getByRole("button", { name: /^Apply \d+$/ })
    .textContent({ timeout: 1000 }).catch(() => null);
  await browser.close();
  srv.close();
  const [load1] = loadavg();
  const out = {
    query, windowMs, bootMs, pressed: label, after: left, load1: Number(load1.toFixed(1)), cpus: cpus().length,
    frames: res.gaps.length,
    frameMs: { p50: q(res.gaps, 0.5), p95: q(res.gaps, 0.95), max: q(res.gaps, 1) },
    framesOver50: res.gaps.filter((g) => g > 50).length,
    longTasks: { count: res.longs.length, totalMs: Math.round(res.longs.reduce((a, b) => a + b, 0)), maxMs: q(res.longs, 1) },
    jPaintMs: { n: res.keys.length, p50: q(res.keys, 0.5), p95: q(res.keys, 0.95), max: q(res.keys, 1) },
    engineNotifies: res.notifies,
    ...(argv.includes("--stacks") ? { stacks: res.stacks } : {}),
    errors: errors.slice(0, 5),
  };
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}

const cmd = argv[0];
if (cmd === "build") await build(resolve(arg("out")), resolve(arg("tree", ROOT)), argv.includes("--names"));
else if (cmd === "run") await run();
else {
  process.stderr.write("usage: screener-apply.mjs build --out DIR | run --dist DIR\n");
  process.exit(2);
}
