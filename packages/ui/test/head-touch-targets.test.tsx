import { createRequire } from "node:module";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { CalendarHead } from "../src/calendar/index.js";
import { BlockedImages, MessageHead } from "../src/mail/index.js";

const require = createRequire(import.meta.url);
const { chromium, webkit } = require("@playwright/test") as typeof import("@playwright/test");

const { build } = require("esbuild") as typeof import("esbuild");

async function styles(entry: string) {
  const bundle = await build({
    entryPoints: [`${import.meta.dirname}/../src/${entry}/index.ts`],
    bundle: true,
    write: false,
    outdir: "out",
    jsx: "automatic",
    external: ["react", "react-dom"],
    loader: { ".woff2": "dataurl" },
  });
  return bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
}

const heads = [
  {
    entry: "calendar",
    action: "Go to a date",
    neighbour: "Today",
    head: (
      <CalendarHead
        title="November"
        hot
        goTo={{ label: "Go to a date" }}
        today={{ label: "Today", alwaysOnPhone: true }}
        before={{ label: "Previous" }}
        after={{ label: "Next" }}
        more={{ label: "More" }}
      />
    ),
  },
  {
    entry: "mail",
    action: "Tracker blocked",
    neighbour: "Casey",
    head: (
      <MessageHead
        sender={{ name: "Newsletter", address: "" }}
        stamp={{ when: "Today", full: false, title: "Show the date." }}
        to={[{ word: "To", people: [{ name: "Casey" }] }]}
        note={
          <BlockedImages
            caption="Tracker blocked"
            sentence="A tracking picture was kept out of this letter."
            open={false}
            onOpen={() => {}}
            onClose={() => {}}
          />
        }
      />
    ),
  },
] as const;

for (const engine of [chromium, webkit]) {
  it.each(heads)(
    `keeps a full touch target for $action in ${engine.name()}`,
    async ({ entry, action, neighbour, head }) => {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } });
        await page.setContent(`<!doctype html><html data-device="phone" data-touch="1" data-face="paper" data-scheme="light">
        <style>${await styles(entry)}</style>
        <body><div class="oh-root">${renderToStaticMarkup(head)}</div></body></html>`);
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        const hits = await button(action).evaluate((control) => {
          const box = control.getBoundingClientRect();
          const x = box.x + box.width / 2;
          const y = box.y + box.height / 2;
          const hit = (left: number, top: number) => control.contains(document.elementFromPoint(left, top));
          return [hit(x - 21, y), hit(x + 21, y), hit(x, y - 21), hit(x, y + 21)];
        });
        expect(hits).toEqual([true, true, true, true]);
        await button(neighbour).tap({ trial: true, timeout: 2000 });
      } finally {
        await browser.close();
      }
    },
  );
}
