import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium } from "@playwright/test";
import { serveLoopback, extractSimulator, addressOf, commitOf } from "../../compare/studio.mjs";
import { cases, picture, fixedPage, ready, still } from "./picture.mjs";

const [, , checkout, revision] = process.argv;
if (!checkout || !revision) throw Error("Supply the design checkout and approved revision");
const commit = commitOf(checkout, revision);
const reference = new URL("reference.json", import.meta.url);
const syncOnly = process.argv[4] === "--sync-only";
const result = syncOnly ? JSON.parse(readFileSync(reference, "utf8")) : { commit, looks: {} };
const site = dirname(extractSimulator(checkout, commit, mkdtempSync(join(tmpdir(), "mail-reference-"))));
const git = (...args) => execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" });
const files = git("ls-tree", "--name-only", commit + ":site")
  .split("\n")
  .filter((name) => /^sync-[\w-]+\.(html|css|js)$/.test(name));
const study = files.find((name) => name.startsWith("sync-activity-") && name.endsWith(".html"));
if (!study) throw Error("Missing sync activity study");
for (const file of files) writeFileSync(join(site, file), git("show", commit + ":site/" + file));
const server = await serveLoopback(site);
const browser = await chromium.launch();
try {
  if (!syncOnly) await captureMail();
  const page = await fixedPage(browser);
  await localOnly(page);
  for (const { id, width, lang, scheme, device } of cases()) {
    const look = result.looks[id];
    await page.setViewportSize({ width, height: 900 });
    const query = new URLSearchParams({
      loaders: "1",
      view: "chosen",
      state: "download",
      device,
      lang,
      scheme,
      open: "0",
    });
    await page.goto(server.base + study + "?" + query);
    await page.addStyleTag({ content: still });
    const frame = page.locator('.sl-frame[data-variant="chosen"]');
    const rail = frame.locator(".tools:has(.sl-main), .sl-tools");
    await rail.locator(".sl-count").waitFor();
    await ready(page);
    look.rail = await picture(rail);
    await rail.locator("[data-toggle]").click();
    const card = frame.locator(".sa-card, .sa-sheet");
    await card.locator(".sl-rows .sl-count").waitFor();
    await ready(page);
    look.card = await picture(card);
    console.log(id, look.rail.width, look.rail.height, look.card.width, look.card.height);
  }
  if (commit !== result.commit) result.syncCommit = commit;
  else delete result.syncCommit;
  writeFileSync(
    reference,
    JSON.stringify(
      result,
      (key, value) => (key === "pixels" && Array.isArray(value) ? value.join(" ") : value),
      2,
    ) + "\n",
  );
} finally {
  await browser.close();
  await server.close();
}

function localOnly(page) {
  return page.route(
    (url) => url.origin !== new URL(server.base).origin,
    (route) => route.abort(),
  );
}

async function captureMail() {
  const page = await fixedPage(browser);
  const compose = await fixedPage(browser);
  await localOnly(page);
  await localOnly(compose);
  const base = server.base + "simulator/";
  let language;
  for (const { width, lang, scheme, device, id } of [...cases()].sort(
    (a, b) => a.lang.localeCompare(b.lang) || a.width - b.width,
  )) {
    const look = (result.looks[id] = {});
    await page.setViewportSize({ width, height: 900 });
    if (lang !== language) {
      await page.goto(addressOf(base, `screen=ohbox&device=desktop&lang=${lang}`));
      await compose.goto(addressOf(base, `screen=compose&state=matched&device=desktop&lang=${lang}`));
      await page.addStyleTag({ content: still });
      await compose.addStyleTag({ content: still });
      language = lang;
    }
    async function show(screen, mode = device) {
      await page.mouse.move(0, 0);
      await page.evaluate(
        ({ screen, mode, scheme }) => {
          const { FS } = window;
          document.querySelector("#fs > .rows")?.remove();
          const params = new URLSearchParams("screen=" + screen);
          FS.set("device", mode);
          FS.set("scheme", scheme);
          FS.set("sync", params.has("sync"));
          FS.go(params.get("screen"), { open: params.get("open"), params: Object.fromEntries(params) });
        },
        { screen, mode, scheme },
      );
      await ready(page);
    }
    for (const name of ["ohbox", "news", "screener"]) {
      // News on a phone normally opens directly on the stream.
      await show(name, name === "news" ? "desktop" : device);
      const row = page.locator(".row:has(.addr)").first();
      await row.evaluate((node, phone) => {
        const stage = document.createElement("div");
        stage.className = "rows";
        stage.style.cssText = "position:fixed;inset:0 auto auto 0;z-index:99999;background:var(--sheet)";
        stage.style.width = (phone ? 382 : node.offsetWidth || 394) + "px";
        document.getElementById("fs").append(stage);
        stage.append(node);
        if (phone) Object.assign(document.getElementById("fs").dataset, { device: "phone", touch: "1" });
        node.removeAttribute("data-open");
        node.removeAttribute("data-focus");
        node.removeAttribute("data-picked");
      }, device === "phone");
      const sample = page.locator("#fs > .rows > .row");
      await page.mouse.move(width - 1, 899);
      look[name] = await picture(sample);
      if (name !== "screener") {
        await sample.evaluate((el) => (el.dataset.open = "1"));
        look[name + "Selected"] = await picture(sample);
        await sample.evaluate((el) => delete el.dataset.open);
        await sample.hover();
        look[name + "Hover"] = await picture(sample);
      }
    }
    await show("ohbox&open=cinderlock-code");
    look.head = await picture(page.locator(".mhead:has(.prot)").first());
    await compose.setViewportSize({ width, height: 900 });
    await compose.evaluate(
      ({ device, scheme }) => {
        window.FS.set("device", device);
        window.FS.set("scheme", scheme);
      },
      { device, scheme },
    );
    await ready(compose);
    look.chip = await picture(compose.locator(".cw-chip").first());
  }
}
