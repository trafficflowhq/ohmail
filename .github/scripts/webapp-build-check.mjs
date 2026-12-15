/**
 * THE WEB BUILD'S OWN CHECKS, run by ci.yml's "suite · webapp next build" job after `next build`.
 *
 *   imports <build log>   exit 1 when the log carries a missing export. webpack reports one as a warning
 *                         and next build exits 0, while the bundle ships the name undefined: a named
 *                         `Activity` from Next's vendored React reached a release that way, and News and
 *                         Receipts threw React #130 on the web.
 *   smoke <webapp dir>    next start over that build on a free port, then /demo (the client over its
 *                         fixtures, no account, no network) in Chromium. Open a message, read the corners of
 *                         its action panel in both faces, compose a letter, visit News and Receipts, verify
 *                         that an unregistered address returns to the Ohbox, and read the panel's corners again
 *                         on `/?demo=1`, the root people reach the mail client by.
 *                         Exit 1 on a server 5xx, an uncaught page error, a React error in the console
 *                         or a view's failure card.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** webpack's wording, and the wording Next rewrites it to. */
const MISSING_EXPORT = [
  /Attempted import error:/,
  /\bexport '[^']*' \((?:imported|reexported) as '[^']*'\) was not found in\b/,
  /\bis not exported from '/,
];

/** Each missing export in a build log, as "<module>: <line>" (the module is the line above it). */
export function importErrors(log) {
  const lines = String(log).split(/\r?\n/);
  const found = [];
  lines.forEach((line, i) => {
    if (!MISSING_EXPORT.some((re) => re.test(line))) return;
    const above = (lines[i - 1] ?? "").trim();
    found.push(/^\.{0,2}\/\S+$/.test(above) ? `${above}: ${line.trim()}` : line.trim());
  });
  return found;
}

const REACT_ERROR = /Minified React error #\d+|React error #\d+/;

/** What one browser event fails the smoke for, or null. */
export function smokeFailure(event) {
  switch (event.kind) {
    case "response":
      return event.status >= 500 ? `server ${event.status} at ${event.url}` : null;
    case "pageerror":
      return `uncaught page error: ${event.text}`;
    case "console":
      return event.type === "error" && REACT_ERROR.test(event.text ?? "") ? `console: ${event.text}` : null;
    case "failcard":
      return `the ${event.text} view drew its failure card`;
    default:
      return null;
  }
}

/** The corner each face gives a round part: the oh face draws it round, Mono square. */
export const PILL_CORNER = { paper: "999px", mono: "0px" };

/**
 * The reader's action panel and its verbs keep the corner of the face, in the sheets as this build ordered them: a
 * bundle that put the kit's first sheet after the parts once squared the verbs inside a round panel on the live web.
 */
async function pillShapes(page) {
  const failures = [];
  const was = await page.evaluate(() => document.documentElement.getAttribute("data-face"));
  for (const [face, corner] of Object.entries(PILL_CORNER)) {
    const seen = await page.evaluate((f) => {
      document.documentElement.setAttribute("data-face", f);
      const corner = (q) => [...document.querySelectorAll(q)].filter((el) => el.getClientRects().length > 0).map((el) => getComputedStyle(el).borderTopLeftRadius);
      return { bar: corner(".oh-actionpanel-bar"), verbs: corner(".oh-actionpanel-verb") };
    }, face);
    if (!seen.bar.length || !seen.verbs.length) failures.push(`the reader drew no action panel to read in ${face}`);
    for (const [part, corners] of Object.entries(seen))
      if (corners.some((c) => c !== corner)) failures.push(`the reader's action panel ${part} in ${face}: corners ${[...new Set(corners)].join(", ")}, not ${corner}`);
  }
  await page.evaluate((f) => {
    if (f === null) document.documentElement.removeAttribute("data-face");
    else document.documentElement.setAttribute("data-face", f);
  }, was);
  return failures;
}

async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

async function smoke(webapp) {
  const req = createRequire(join(resolve(webapp), "package.json"));
  const nextCli = join(dirname(req.resolve("next/package.json")), "dist/bin/next");
  const { chromium } = req("playwright");
  const port = await freePort();
  // Named `localhost`: the root's rewrite to the mail client names the host it was asked on, and a server bound to
  // 127.0.0.1 hands that back as another origin, so `/?demo=1` would only redirect to itself.
  const origin = `http://localhost:${port}`;
  const server = spawn(process.execPath, [nextCli, "start", "-p", String(port), "-H", "localhost"], {
    cwd: webapp,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  server.stdout.on("data", (d) => (serverLog += d));
  server.stderr.on("data", (d) => (serverLog += d));
  const failures = [];
  let browser = null;
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      if (server.exitCode !== null) throw new Error(`next start exited ${server.exitCode}\n${serverLog}`);
      const up = await fetch(`${origin}/version`).then((r) => r.status, () => 0);
      if (up > 0) break;
      if (Date.now() > deadline) throw new Error(`next start did not answer in 60 s\n${serverLog}`);
      await new Promise((r) => setTimeout(r, 250));
    }
    browser = await chromium.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(30_000);
    const note = (event) => {
      const f = smokeFailure(event);
      if (f) failures.push(f);
    };
    page.on("response", (r) => note({ kind: "response", url: r.url(), status: r.status() }));
    page.on("pageerror", (e) => note({ kind: "pageerror", text: e.stack ?? String(e) }));
    page.on("console", (m) => note({ kind: "console", type: m.type(), text: m.text().split("\n", 2).join("\n") }));
    const doc = await page.goto(`${origin}/demo#/ohbox`, { waitUntil: "load" });
    if (!doc || doc.status() >= 400) failures.push(`/demo answered ${doc?.status() ?? "nothing"}`);
    const inbox = page.locator("section.fr-list .ob-list");
    // A row is a list item whose open control is the button the row's own lines name.
    const firstLetter = inbox.locator(".oh-row[data-listing] > .oh-row-open").first();
    await firstLetter.waitFor();
    await firstLetter.click();
    await page.getByRole("region", { name: "Open message", exact: true }).getByRole("heading").first().waitFor();
    for (const f of await pillShapes(page)) failures.push(`/demo: ${f}`);
    await page.keyboard.press("c");
    await page.getByRole("textbox", { name: "Subject", exact: true }).waitFor();
    if (await page.locator(".view-fail:visible").count()) note({ kind: "failcard", text: "Compose" });
    for (const [path, title] of [["reads", "News"], ["receipts", "Receipts"]]) {
      await page.evaluate((id) => { window.location.hash = `#/${id}`; }, path);
      const list = page.locator("section.fr-list");
      await list.getByRole("heading", { name: title, exact: true }).waitFor();
      const first = list.locator(".oh-row[data-listing][data-id]").first();
      const letter = await first.getAttribute("data-id");
      if (!letter) throw new Error(`${title} has no first message`);
      await first.locator(":scope > .oh-row-open").click();
      await page.waitForURL((url) => url.hash === `#/${path}/m/${letter}`);
      if (await page.locator(".view-fail:visible").count()) note({ kind: "failcard", text: title });
    }
    await page.evaluate(() => { window.location.hash = "#/unknown-place"; });
    await page.waitForURL((url) => url.hash === "#/ohbox");
    await firstLetter.waitFor();
    // The mail client as people reach it: the root, whose shell and its sheets load after the opening frame's. The
    // sheets arrive in another order there than on /demo.
    const root = await page.goto(`${origin}/?demo=1#/ohbox`, { waitUntil: "load" });
    if (!root || root.status() >= 400) failures.push(`/?demo=1 answered ${root?.status() ?? "nothing"}`);
    await firstLetter.waitFor();
    await firstLetter.click();
    await page.getByRole("region", { name: "Open message", exact: true }).getByRole("heading").first().waitFor();
    for (const f of await pillShapes(page)) failures.push(`/?demo=1: ${f}`);
  } finally {
    await browser?.close();
    server.kill("SIGTERM");
  }
  return failures;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [verb, arg] = process.argv.slice(2);
  if (verb === "imports" && arg) {
    const found = importErrors(readFileSync(arg, "utf8"));
    for (const f of found) console.log(`::error::next build: ${f}`);
    if (found.length) console.log(`next build: ${found.length} missing export(s); webpack warned and exited 0.`);
    process.exit(found.length ? 1 : 0);
  } else if (verb === "smoke" && arg) {
    const failures = await smoke(arg).catch((e) => [String(e?.stack ?? e)]);
    for (const f of failures) console.log(`::error::webapp smoke: ${f}`);
    if (!failures.length) console.log("webapp smoke: Ohbox, Reader and its panel's corners, Compose, News, Receipts and the unknown-address fallback passed.");
    process.exit(failures.length ? 1 : 0);
  } else {
    console.error("usage: webapp-build-check.mjs imports <build log> | smoke <webapp dir>");
    process.exit(2);
  }
}
