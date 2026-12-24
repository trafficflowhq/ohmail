import { chromium, expect as visible } from "@playwright/test";
import { build } from "esbuild";
import { beforeAll, expect, it } from "vitest";

let html: string;
beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import "./packages/tokens/src/tokens.css";
        import "./packages/tokens/src/faces.css";
        import "./packages/tokens/src/mono.css";
        import "./packages/tokens/src/design/fonts.css";
        import "./packages/app/test/states/squares-reader-1-page.tsx";
      `,
      resolveDir: process.cwd(),
    },
    bundle: true, write: false, outdir: "out", format: "esm", platform: "browser",
    conditions: ["ohmail-source"], jsx: "automatic", loader: { ".woff2": "dataurl", ".svg": "text" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const part = (suffix: string) => bundle.outputFiles.find(file => file.path.endsWith(suffix))!.text;
  html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>${part(".css")}html,body,#root{margin:0;height:100%}.st-pane{flex:1;min-height:0;overflow:hidden}</style>
    <body class="today"><div id="root"></div><script type="module">${part(".js").replace(/<\/script/g, "<\\/script")}</script>`;
});

it.each([
  { width: 1440, delayed: false },
  { width: 360, delayed: false },
  { width: 390, delayed: false },
  { width: 412, delayed: false },
  { width: 390, delayed: true },
])("keeps the reading passage after Calendar at $width px with delayed body $delayed", async ({ width, delayed }) => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const origin = "http://localhost";
    await page.route("**/*", (route) => route.request().url().startsWith(origin + "/")
      ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html })
      : route.abort());
    const phone = width < 500;
    const query = new URLSearchParams("switch&n=32&open=3&motion=full");
    if (phone) query.set("device", "phone");
    if (delayed) query.set("lateBody", "");
    await page.goto(origin + "/?" + query);
    await page.getByRole("button", { name: / plan$/ }).click();

    const reader = page.getByRole(phone ? "dialog" : "region", { name: "Reading", exact: true });
    const scope = phone ? page : reader;
    const scroll = scope.locator("[data-reading-scroll]");
    await scope.getByRole("group", { name: /^32 messages,/ }).waitFor();
    await scope.getByRole("button", { name: /quoted text/i }).first().waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const initial = await scroll.evaluate((element) => element.scrollTop);
    expect(initial).toBeGreaterThan(500);
    await scroll.hover();
    await page.mouse.wheel(0, -1000);
    await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeLessThan(initial - 500);
    await page.waitForTimeout(400);

    const before = await scroll.evaluate((element) => {
      const viewportTop = element.getBoundingClientRect().top;
      const line = viewportTop + 160;
      const letter = [...element.querySelectorAll("[data-conv-id]")].find((panel) => {
        const { top, bottom } = panel.getBoundingClientRect();
        return top <= line && bottom > line;
      });
      return letter === undefined ? null : {
        id: letter.getAttribute("data-conv-id"),
        offset: letter.getBoundingClientRect().top - viewportTop,
      };
    });
    expect(before?.id).toBeTruthy();

    const square = scroll.locator("[data-conv-id][aria-current=true]");
    const active = await square.getAttribute("data-conv-id");
    const products = page.getByRole("group", { name: "Mail or Calendar" });
    if (phone) await page.keyboard.type("gc");
    else await products.getByRole("button", { name: "Calendar" }).click();
    await visible(page.getByRole("heading", { name: "Calendar week" })).toBeVisible();
    await visible(reader).toHaveCount(0);
    await visible(scroll).toHaveCount(0);
    const trace = await page.evaluateHandle((id) => {
      const frames: number[] = [];
      function sample() {
        const el = document.querySelector<HTMLElement>("[data-reading-scroll]");
        const panels = [...(el?.querySelectorAll("[data-conv-id]") ?? [])];
        const i = panels.findIndex(l => l.getAttribute("data-conv-id") === id);
        if (el && i >= 0) {
          const scale = el.getBoundingClientRect().height / el.offsetHeight;
          frames.push((panels[i]!.getBoundingClientRect().top - el.getBoundingClientRect().top) / scale);
        }
        if (frames.length < 30) requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
      return frames;
    }, before!.id);
    if (phone) await page.keyboard.type("gm");
    else await products.getByRole("button", { name: "Mail" }).click();
    await visible(scroll).toBeVisible();
    if (delayed) {
      const latest = scroll.locator("[data-conv-id]").last();
      const short = await latest.evaluate(element => element.clientHeight);
      await page.evaluate(() => (window as unknown as { deliverLatestBody(): void }).deliverLatestBody());
      await expect.poll(() => latest.evaluate(element => element.clientHeight)).toBeGreaterThan(short);
    }
    await page.waitForTimeout(400);

    const offset = await scroll.evaluate((element, id) => {
      const letter = [...element.querySelectorAll("[data-conv-id]")].find(
        (panel) => panel.getAttribute("data-conv-id") === id,
      );
      return letter ? letter.getBoundingClientRect().top - element.getBoundingClientRect().top : null;
    }, before!.id);
    const frames = await trace.jsonValue();
    expect(await square.getAttribute("data-conv-id")).toBe(active);
    expect(frames.length).toBeGreaterThan(0);
    expect(Math.max(...frames.map(value => Math.abs(value - before!.offset)))).toBeLessThanOrEqual(2);
    expect(offset).not.toBeNull();
    expect(Math.abs(offset! - before!.offset)).toBeLessThanOrEqual(2);
    const restored = await scroll.evaluate(element => element.scrollTop);
    await scroll.hover();
    await page.mouse.wheel(0, -600);
    await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeLessThan(restored - 300);
  } finally {
    await browser.close();
  }
}, 60_000);
