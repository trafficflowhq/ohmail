import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SHARED_CSP_DIRECTIVES } from "../app/security-headers";

/**
 * THE READER'S FRAME DRAWS A PICTURE ITS WINDOW MINTED — in Chromium (WebView2, Chrome) and WebKit
 * (WKWebView, WebKitGTK, Safari). A browser door hands the frame each embedded picture as the object
 * URL its window minted. The frame can read one only because it shares the window's origin
 * (`allow-same-origin` in `FRAME_SANDBOX`, no scripts) and its policy names `blob:`; the two
 * controls take each away and the picture must not draw. Page: `inline-frame/entry.ts` (the real
 * sanitizer, document and sandbox), under the web app's and each desktop window's own policy.
 * Read by pixels as well as by `naturalWidth`: an opaque frame cannot be asked.
 */

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const pw = require_("@playwright/test") as typeof import("@playwright/test");
type Browser = Awaited<ReturnType<typeof pw.chromium.launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
const ROOT = process.cwd();
const ORIGIN = "https://app.ohmail.test";

/** A desktop window's policy as its document carries it: the config's, less `frame-ancestors`. */
const desktopPolicy = (file: string): string =>
  (JSON.parse(readFileSync(join(ROOT, "apps/desktop/src-tauri", file), "utf8")) as { app: { security: { csp: string } } })
    .app.security.csp.split("; ").filter((d) => !d.startsWith("frame-ancestors ")).join("; ");
const POLICIES: Record<string, string> = {
  "the web app's": [...SHARED_CSP_DIRECTIVES.filter((d) => !d.startsWith("frame-ancestors ")), "script-src 'self'"].join("; "),
  "the Linux window's": desktopPolicy("tauri.linux.conf.json"),
  "the Windows window's": desktopPolicy("tauri.windows.conf.json"),
};

function chunk(tag: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(tag, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([head, body, crc]);
}

/** A 32x32 PNG of pure red: a drawn picture is 1024 red pixels in the frame's screenshot. */
function redPng(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(32, 0);
  ihdr.writeUInt32BE(32, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: 32 }, () => [255, 0, 0]).flat())]);
  const raw = Buffer.concat(Array.from({ length: 32 }, () => row));
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}
const PNG = [...redPng()];

let bundle = "";
const dirs: string[] = [];
beforeAll(async () => {
  const { build } = await import("esbuild");
  const out = mkdtempSync(join(tmpdir(), "ohmail-inline-frame-"));
  dirs.push(out);
  await build({
    entryPoints: [join(ROOT, "apps/webapp/test/inline-frame/entry.ts")],
    bundle: true, format: "iife", platform: "browser", target: ["es2020"], jsx: "automatic", outdir: out,
    alias: { "next-intl": join(ROOT, "apps/webapp/test/editor-feel/intl-shim.mjs") },
    loader: { ".css": "empty", ".svg": "empty", ".png": "empty", ".woff2": "empty", ".json": "json" },
    banner: { js: "window.process = window.process || { env: {} };" },
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_API_BASE": "undefined" },
    logLevel: "warning",
  });
  bundle = readFileSync(join(out, "entry.js"), "utf8");
}, 120_000);
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

interface Arm { carrier: "blob" | "data"; sandbox?: string; policyWithoutBlob?: boolean }
type Rig = {
  displayPictures: typeof import("../../../packages/letter-body/src/display-pictures").displayPictures;
  SCREEN_PICTURES: string;
  mountPictures: (png: number[], consent: boolean) => { requested: string[]; objectUrl: string; data: string };
  mountBrought: (png: number[], html: string, refuse: string) => { asked: string[]; most: () => number; show: (open: boolean) => void };
  mount: (png: number[], arm: Arm) => Promise<{ written: boolean; policy: string | null; sandbox: string; naturalWidth: number | null }>;
  mountAsk: (arm: boolean, hosted?: boolean) => Promise<{
    asks: string[]; href: string | null; marked: boolean; at: Record<"ask" | "honest", { x: number; y: number }>;
  }>;
  redPixels: (b64: string) => Promise<number>;
  FRAME_SANDBOX: string;
};

async function open(browser: Browser, policy: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) => {
    if (new URL(route.request().url()).pathname === "/rig.js") return route.fulfill({ contentType: "application/javascript", body: bundle });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><body></body><script src="/rig.js"></script>`,
    });
  });
  await page.goto(`${ORIGIN}/index.html`);
  await page.waitForFunction(() => typeof (window as unknown as { rig?: unknown }).rig === "object");
  return page;
}

async function arm(page: Page, a: Arm) {
  const result = await page.evaluate(([png, x]) => (window as unknown as { rig: Rig }).rig.mount(png as number[], x as Arm), [PNG, a] as const);
  const shot = await page.locator("iframe").screenshot();
  const red = await page.evaluate((b64) => (window as unknown as { rig: Rig }).rig.redPixels(b64), shot.toString("base64"));
  return { result, red };
}

const ENGINES = [["chromium", pw.chromium], ["webkit", pw.webkit]] as const;
for (const [name, engine] of ENGINES) {
  const present = existsSync(engine.executablePath());
  describe.runIf(present)(`${name}: the reader's frame and a picture its window minted`, () => {
    let browser: Browser | null = null;
    beforeAll(async () => { browser = await engine.launch(); }, 120_000);
    afterAll(async () => { await browser?.close(); });

    it("settles a resize burst and reuses larger copies across repeated column changes", async () => {
      const page = await open(browser!, POLICIES["the web app's"]!);
      try {
        const result = await page.evaluate(async () => {
          const rig = (window as unknown as { rig: Rig }).rig;
          Object.defineProperty(window, "devicePixelRatio", { value: 2 });
          const sheet = document.createElement("style");
          sheet.textContent = rig.SCREEN_PICTURES;
          const column = document.createElement("div");
          document.body.append(sheet, column);
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d")!;
          const images = Array.from({ length: 28 }, (_, i) => {
            ctx.fillRect(i, 0, 1, 1);
            const img = new Image();
            img.style.width = "100%";
            img.src = canvas.toDataURL();
            column.append(img);
            return img;
          });
          await Promise.all(images.map((img) => img.decode()));
          const create = URL.createObjectURL;
          const revoke = URL.revokeObjectURL;
          let made = 0;
          let live = 0;
          URL.createObjectURL = (blob) => { made++; live++; return create(blob); };
          URL.revokeObjectURL = (url) => { live--; revoke(url); };
          const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
          const check = async (width: number) => {
            column.style.width = width + "px";
            await wait(220);
            for (let tries = 0; tries < 80; tries++) {
              const copies = images.map((img) => getComputedStyle(img).backgroundImage);
              if (copies.every((copy) => copy.startsWith("url("))) {
                const sizes = await Promise.all(copies.map(async (copy) => {
                  const image = new Image();
                  image.src = copy.slice(5, -2);
                  await image.decode();
                  return image.naturalWidth;
                }));
                if (Math.min(...sizes) >= width * devicePixelRatio) return { made, live };
              }
              await wait(40);
            }
            throw Error("Missing or undersized screen picture");
          };
          column.style.width = "40px";
          const release = rig.displayPictures(column, () => undefined);
          const counts = [await check(40)];
          for (const width of [45, 50, 55]) {
            column.style.width = width + "px";
            await wait(30);
          }
          for (const width of [60, 35, 50, 80, 40]) counts.push(await check(width));
          release?.();
          await Promise.resolve();
          return { counts, live };
        });
        expect(result).toEqual({ counts: [28, 56, 56, 56, 84, 84].map((made) => ({ made, live: 28 })), live: 0 });
      } finally {
        await page.context().close();
      }
    }, 30_000);

    it("shows the original during pinch zoom and restores the screen copy afterwards", async () => {
      const page = await open(browser!, POLICIES["the web app's"]!);
      try {
        await page.evaluate((bytes) => (window as unknown as { rig: Rig }).rig.mountPictures(bytes, false), PNG);
        const picture = page.frameLocator("iframe").locator("img").first();
        await page.waitForFunction(() => {
          const img = document.querySelector("iframe")?.contentDocument?.images[0];
          return img && getComputedStyle(img).backgroundImage.startsWith("url(");
        });
        const zoom = (scale: number) => page.evaluate((value) => {
          Object.defineProperty(visualViewport, "scale", { configurable: true, value });
          visualViewport!.dispatchEvent(new Event("resize"));
        }, scale);
        const background = () => picture.evaluate((img) => getComputedStyle(img).backgroundImage);
        const before = await background();
        await zoom(2);
        expect(await background()).toBe("none");
        expect(await picture.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(32);
        await zoom(1);
        expect(await background()).toBe(before);
      } finally {
        await page.context().close();
      }
    });

    for (const consent of [true, false]) {
      it(`uses one screen copy per picture, keeps originals for save and print, consent ${consent}`, async () => {
        const page = await open(browser!, POLICIES["the web app's"]!);
        try {
          const requests: string[] = [];
          page.on("request", (r) => { if (/^https?:/.test(r.url())) requests.push(r.url()); });
          const result = await page.evaluate(async ([bytes, allow]) => {
            const { requested, objectUrl, data } = (window as unknown as { rig: Rig }).rig.mountPictures(bytes, allow);
            for (let tries = 0; tries < 100; tries++) {
              const doc = document.querySelector("iframe")?.contentDocument;
              const images = Array.from(doc?.images ?? []);
              const copies = images.map((img) => getComputedStyle(img).backgroundImage);
              if (copies.length === 4 && copies.filter((c) => c.startsWith("url(")).length === (allow ? 3 : 2)) {
                const variant = new Image();
                variant.src = copies[0]!.slice(5, -2);
                await variant.decode();
                return {
                  size: [variant.naturalWidth, variant.naturalHeight],
                  shared: copies[0] === copies[1],
                  originals: images[0]!.currentSrc === objectUrl && (!allow || images[2]!.currentSrc === data),
                  blocked: copies[3] === "none" && (allow || copies[2] === "none"),
                  requests: requested.map((url) => url.endsWith("/story")),
                };
              }
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            return null;
          }, [PNG, consent] as const);
          expect(result).toEqual({ size: [16, 16], shared: true, originals: true, blocked: true, requests: consent ? [true] : [] });
          expect(requests.length).toBe(0);
          const shot = await page.locator("iframe").screenshot();
          expect(await page.evaluate((b64) => (window as unknown as { rig: Rig }).rig.redPixels(b64), shot.toString("base64")))
            .toBeGreaterThanOrEqual(consent ? 768 : 512);
          await page.emulateMedia({ media: "print" });
          expect(await page.frameLocator("iframe").locator("img").first().evaluate((img) => getComputedStyle(img).backgroundImage)).toBe("none");
          if (name === "chromium") expect((await page.pdf()).toString("latin1")).toMatch(/\/Width 32\s+\/Height 32/);
        } finally {
          await page.context().close();
        }
      }, 60_000);
    }

    for (const label of ["the Linux window's", "the Windows window's"]) {
      it(`${label} policy: a letter in an app draws every picture it names, offers a refused one again, and asks once`, async () => {
        const page = await open(browser!, POLICIES[label]!);
        const sent: string[] = [];
        page.on("request", (r) => { if (/^https?:/.test(r.url())) sent.push(r.url()); });
        const at = (name: string) => `https://shop.invalid/${name}.png`;
        const wares = Array.from({ length: 30 }, (_, i) => at(`ware-${i}`));
        // One is as wide as its box and names its shape: refused, it may not stand as high as it is wide.
        const shape = (u: string) => u === wares[17] ? 'width="600" height="200" style="width:90px;height:auto"' : 'width="20" height="20"';
        const html = `<table style="background-image:url(${at("banner")})"><tr><td>${
          [...wares, at("line"), at("line"), at("line")].map((u) => `<img src="${u}" ${shape(u)}>`).join("")
        }<img src="${at("open")}" width="1" height="1"><p style="width:1px;height:1px;background:url(${at("seen")})"></p></td></tr></table>`;
        /* Drawn pictures, the banner behind them, the refused one's height, and whether the letter offers it again. */
        const drawn = () => page.evaluate(() => {
          const doc = document.querySelector("iframe")?.contentDocument;
          const images = [...(doc?.images ?? [])].filter((img) => img.naturalWidth === 32);
          const banner = doc?.querySelector("table");
          return {
            images: images.length,
            banner: banner ? getComputedStyle(banner).backgroundImage.startsWith('url("data:image/png') : false,
            refused: doc?.images[17]?.getBoundingClientRect().height,
            retry: [...document.querySelectorAll("button")].filter((b) => b.textContent === "Retry images.").length,
          };
        });
        try {
          const rig = await page.evaluateHandle(
            ([png, letter, refuse]) => (window as unknown as { rig: Rig }).rig.mountBrought(png, letter, refuse),
            [PNG, html, wares[17]!] as const,
          );
          await expect.poll(drawn, { timeout: 15_000 }).toEqual({ images: 32, banner: true, refused: 30, retry: 1 });
          const first = await rig.evaluate((r) => ({ asked: [...r.asked].sort(), most: r.most() }));
          expect(new Set(first.asked).size, "a picture was asked for twice").toBe(first.asked.length);
          expect(first.asked, "a tracking picture was asked for").toEqual([...wares, at("line"), at("banner")].sort());
          expect(first.most).toBeLessThanOrEqual(6);

          await page.getByRole("button", { name: "Retry images." }).click();
          await expect.poll(drawn, { timeout: 5_000 }).toEqual({ images: 33, banner: true, refused: 90, retry: 0 });
          expect(await rig.evaluate((r) => r.asked.length)).toBe(first.asked.length + 1);

          await rig.evaluate((r) => r.show(false));
          await expect.poll(() => page.locator("iframe").count()).toBe(0);
          await rig.evaluate((r) => r.show(true));
          await expect.poll(drawn, { timeout: 5_000 }).toEqual({ images: 33, banner: true, refused: 90, retry: 0 });
          expect(await rig.evaluate((r) => r.asked.length), "the letter opened again asked its sender again").toBe(first.asked.length + 1);
          expect(sent, "the letter's frame asked the network itself").toEqual([]);
        } finally {
          await page.context().close();
        }
      }, 60_000);
    }

    it("the letter asks for asynchronous decoding and keeps the picture on screen and in print", async () => {
      const page = await open(browser!, POLICIES["the web app's"]!);
      try {
        const picture = await arm(page, { carrier: "data" });
        expect(picture.result.naturalWidth).toBe(32);
        expect(picture.red).toBeGreaterThan(900);
        if (name === "chromium") {
          const pdf = await page.pdf();
          expect(/\/Subtype\s*\/Image\b/.test(pdf.toString("latin1"))).toBe(true);
        }
        const decoding = await page.evaluate(() =>
          document.querySelector("iframe")?.contentDocument?.querySelector("img")?.decoding,
        );
        expect(decoding).toBe("async");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    for (const [label, policy] of Object.entries(POLICIES)) {
      it(`${label} policy: drawn in the reader's frame; not without allow-same-origin, not without blob: in its policy`, async () => {
        const page = await open(browser!, policy);
        const reader = await page.evaluate(() => (window as unknown as { rig: Rig }).rig.FRAME_SANDBOX);
        expect(reader.split(" ")).toContain("allow-same-origin");

        const drawn = await arm(page, { carrier: "blob" });
        expect(drawn.result).toMatchObject({ written: true, policy: "img-src data: blob:", sandbox: reader, naturalWidth: 32 });
        expect(drawn.red, "the minted picture did not draw in the reader's frame").toBeGreaterThan(900);

        const opaque = reader.split(" ").filter((t) => t !== "allow-same-origin").join(" ");
        const control = await arm(page, { carrier: "blob", sandbox: opaque });
        expect(control.result).toMatchObject({ written: true, sandbox: opaque, naturalWidth: null });
        expect(control.red, "a frame of another origin drew the window's picture").toBe(0);

        const unlisted = await arm(page, { carrier: "blob", policyWithoutBlob: true });
        expect(unlisted.result).toMatchObject({ written: true, policy: "img-src data:", naturalWidth: 0 });
        expect(unlisted.red, "the frame drew a blob: its policy does not name").toBe(0);

        const data = await arm(page, { carrier: "data" });
        expect(data.result).toMatchObject({ written: true, naturalWidth: 32 });
        expect(data.red, "the instrument cannot see a drawn picture").toBeGreaterThan(900);
        process.stderr.write(`[inline-frame] ${name}, ${label} policy: red pixels drawn ${drawn.red}, ` +
          `no allow-same-origin ${control.red}, no blob: in the policy ${unlisted.red}, data: ${data.red}\n`);
        await page.context().close();
      }, 60_000);
    }

    it("Back restores the warning after its source letter closes", async () => {
      const page = await open(browser!, POLICIES["the web app's"]!);
      const context = page.context();
      const destination = "https://evil.ohmail.test/x?n=1";
      let visits = 0;
      try {
        await context.route(destination, (route) => {
          visits += 1;
          return route.fulfill({ contentType: "text/html", body: "<p>The destination.</p>" });
        });
        await context.route(`${ORIGIN}/link-warning`, (route) =>
          route.fulfill({
            contentType: "text/html",
            body: '<!doctype html><meta charset="utf-8"><body></body><script src="/rig.js"></script>',
          }),
        );
        await context.route(`${ORIGIN}/rig.js`, (route) =>
          route.fulfill({ contentType: "application/javascript", body: bundle }),
        );
        const armed = await page.evaluate(() => (window as unknown as { rig: Rig }).rig.mountAsk(true, true));
        const opened = context.waitForEvent("page");
        await page.mouse.click(armed.at.ask.x, armed.at.ask.y);
        const warning = await opened;
        const approve = warning.frameLocator("iframe").getByRole("link", { name: "Open evil.ohmail.test" });
        await approve.waitFor();
        expect(visits).toBe(0);
        await page.close();
        await approve.click();
        await warning.waitForURL(destination);
        await warning.goBack();
        await approve.waitFor();
        expect(await warning.title()).toBe("Open this link?");
        expect(visits).toBe(1);
      } finally {
        await context.close();
      }
    }, 60_000);

    /* THE WEB ASKS OUTSIDE THE LETTER (`link-ask.ts`). A marked link reaches the frame with no
       address; once armed, its press opens ohmail's own page in a new tab under the frame's sandbox,
       naming the real host and holding the one link there. Mutations: the arming removed → no tab
       opens; the address left on the link → the press opens the destination itself. */
    it("the web app's policy: an armed marked link opens ohmail's page naming the real host; an honest one opens; unarmed, nothing", async () => {
      const page = await open(browser!, POLICIES["the web app's"]!);
      const context = page.context();
      await context.route("https://elsewhere.ohmail.test/**", (route) =>
        route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Elsewhere</title><p>The page.</p>" }));
      const errors: string[] = [];
      const watch = (p: Page): void => {
        p.on("console", (m) => { if (m.type() === "error") errors.push(`${p.url()}: ${m.text()}`); });
        p.on("pageerror", (e) => errors.push(`${p.url()}: ${e.message}`));
      };
      watch(page);
      context.on("page", watch);
      const asked: string[] = [];
      context.on("request", (r) => asked.push(r.url()));
      const rig = (arm: boolean) => page.evaluate((a) => (window as unknown as { rig: Rig }).rig.mountAsk(a), arm);
      // A real press, where the link stands: nothing is run inside the frame, which has no scripts.
      const press = async (at: { x: number; y: number }): Promise<Page | null> => {
        const opened = context.waitForEvent("page", { timeout: 3000 }).catch(() => null);
        await page.mouse.click(at.x, at.y);
        const tab = await opened;
        await tab?.waitForLoadState("domcontentloaded");
        return tab;
      };

      const unarmed = await rig(false);
      expect({ ...unarmed, at: undefined }).toEqual({ asks: ["https://evil.ohmail.test/x?n=1"], href: null, marked: true, at: undefined });
      expect(await press(unarmed.at.ask), "a marked link opened something before it was armed").toBeNull();

      const armed = await rig(true);
      expect(armed.href).toMatch(/^blob:/);
      const ask = await press(armed.at.ask);
      expect(ask, "the armed link opened no tab").not.toBeNull();
      const askedAt = ask!.url();
      expect(askedAt).toMatch(/^blob:/);
      const said = await ask!.locator("body").innerText();
      expect(said).toContain("This link goes to evil.ohmail.test.");
      expect(said).toContain("https://evil.ohmail.test/x?n=1");
      expect(said, "the ask page named the decoy").not.toContain("bank.ohmail.test");
      expect(await ask!.locator("a").evaluateAll((as) => as.map((a) => a.getAttribute("href"))))
        .toEqual(["https://evil.ohmail.test/x?n=1"]);
      await ask!.close();

      const honest = await press(armed.at.honest);
      expect(honest?.url()).toBe("https://elsewhere.ohmail.test/page");
      await honest?.close();

      expect(errors).toEqual([]);
      const fetched = asked.filter((u) => !/^(?:blob|data):/.test(u) && !u.startsWith(ORIGIN) && !u.startsWith("https://elsewhere.ohmail.test/"));
      expect(fetched, "the ask fetched something").toEqual([]);
      process.stderr.write(`[inline-frame] ${name}: the armed marked link opened ${askedAt.slice(0, 5)}… and the honest one its page\n`);
      await context.close();
    }, 60_000);
  });
}
