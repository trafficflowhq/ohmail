import { join } from "node:path";
import { chromium } from "@playwright/test";
import { build } from "esbuild";
import { expect, it } from "vitest";

it("keeps the whole draft name when the composer narrows and widens", async () => {
  const editor = join(__dirname, "../../ui/src/mail/Editor");
  const bundle = await build({
    stdin: {
      resolveDir: editor,
      loader: "tsx",
      contents: `
        import {createRoot} from "react-dom/client";
        import {DraftControl} from "./DraftControl";
        const root = createRoot(document.querySelector("main"));
        window.draw = (label, short) => root.render(<DraftControl idle label={label} short={short} />);
      `,
    },
    bundle: true,
    write: false,
    jsx: "automatic",
    outfile: "draft.js",
  });
  const css = bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
  const script = bundle.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>${css} main { container-type: inline-size; }</style><main></main>`);
    await page.addScriptTag({ content: script });
    for (const [label, short] of [
      ["Draft from your text", "Draft from text"],
      ["Aus deinem Text entwerfen", "Aus Text entwerfen"],
    ] as const) {
      await page.evaluate(
        ([label, short]) => {
          (window as Window & { draw: (label: string, short: string) => void }).draw(label, short);
        },
        [label, short] as const,
      );
      for (const width of [350, 600]) {
        await page.locator("main").evaluate((node, width) => (node.style.width = `${width}px`), width);
        const visible = width === 350 ? short : label;
        const button = page.getByRole("button");
        await expect.poll(() => button.innerText()).toBe(visible);
        await expect.poll(() => button.ariaSnapshot()).toContain(`button "${label}"`);
      }
    }
  } finally {
    await browser.close();
  }
});
