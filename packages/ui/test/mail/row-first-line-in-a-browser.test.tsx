/**
 * A ROW'S FIRST LINE NEVER COLLIDES. The sender, the mailbox badge, the squares, the paper-clip and the time share
 * one line of a list that can be very narrow (a foldable's list column). Whatever the width, the time stands whole
 * inside the row, nothing is drawn over anything else, and the sender's name is what gives way first.
 * Drawn in Chromium with the mail entry's own sheets and faces.
 */
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch } from "../../../../test/compare/render.mjs";
import { ReadSquares, Row, Rows, type RowProps } from "../../src/mail/index.js";
import { DEVICES, entryCss, fontsCss, type Device } from "../compare/harness.js";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium, webkit } = require_("@playwright/test") as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof launch>> | null = null;
beforeAll(async () => {
  browser = await launch(chromium);
}, 120_000);
afterAll(async () => {
  await Promise.all([...staticTabs.values()].map((tab) => tab.close()));
  await browser?.close();
});

interface Part {
  name: string;
  left: number;
  right: number;
  /** Its words are wider than its box. */
  cut: boolean;
}
interface Seen {
  row: { left: number; right: number };
  parts: Part[];
  /** The sender's width in its own ems. */
  whoEm: number;
  placeGaps: number[];
}

const seen = (): Seen => {
  const row = document.querySelector<HTMLElement>(".oh-row")!;
  const line = row.querySelector<HTMLElement>(".oh-row-first")!;
  const top = line.getBoundingClientRect();
  const parts: Part[] = [];
  const named: [string, string][] = [
    ["who", ".oh-row-who"],
    ["mailbox", ".oh-row-mailbox"],
    ["squares", ".oh-readsquares"],
    ["file", ".oh-row-file"],
    ["when", ".oh-row-when"],
  ];
  for (const [name, selector] of named) {
    const el = line.querySelector<HTMLElement>(`:scope > ${selector}, :scope ${selector}`);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if ((r.width === 0 && name !== "mailbox") || r.top >= top.bottom) continue;
    const words = el.querySelector<HTMLElement>(":scope > .oh-tag") ?? el;
    const cut =
      words.scrollWidth > words.clientWidth + 1 || words.getBoundingClientRect().right > r.right + 0.5;
    parts.push({ name, left: r.left, right: r.right, cut });
  }
  const who = line.querySelector<HTMLElement>(".oh-row-who")!;
  const r = row.getBoundingClientRect();
  const own = document.querySelector("button[data-own]")?.getBoundingClientRect();
  const placeGaps = [...document.querySelectorAll("button[data-place-verb]")].map(
    (button) => (own?.left ?? 0) - button.getBoundingClientRect().right,
  );
  return {
    placeGaps,
    row: { left: r.left, right: r.right },
    parts,
    whoEm: who.getBoundingClientRect().width / parseFloat(getComputedStyle(who).fontSize),
  };
};

const staticTabs = new Map<Device, import("@playwright/test").Page>();
async function drawn(props: RowProps, width: number, device: Device): Promise<Seen> {
  const root = { "data-face": "paper", "data-scheme": "light", ...DEVICES[device].root, "data-icons": "1" };
  const attrs = Object.entries(root)
    .map(([k, v]) => ` ${k}="${v}"`)
    .join("");
  const [w, h] = DEVICES[device].window;
  let tab = staticTabs.get(device);
  if (!tab) {
    tab = await browser!.newPage({ viewport: { width: w, height: h } });
    staticTabs.set(device, tab);
  }
  await tab.setContent(`<!doctype html><html lang="en" class="oh-root"${attrs}><head><meta charset="utf-8">
<style>${await fontsCss()}</style><style>${await entryCss("mail")}</style><style>html,body{margin:0}</style></head>
<body><div style="width:${width}px${device === "fold" ? ";--sq-slots:4" : ""}">${renderToStaticMarkup(
    <Rows label="Mail">
      <Row {...props} />
    </Rows>,
  )}</div></body></html>`);
  await tab.evaluate(() => document.fonts.ready);
  return (await tab.evaluate(seen)) as Seen;
}

/** A middle-wide window's list shows four and counts the others, as `--sq-slots` says there. */
const squares = (count: number, device: Device = "desktop") => (
  <ReadSquares
    squares={Array.from({ length: count }, () => "read" as const)}
    axis="row"
    label=""
    run={
      device === "fold" && count > 4
        ? {
            from: count - 4,
            to: count,
            scale: Array.from({ length: count }, (_, i) => (i < count - 4 ? 0 : 1)),
          }
        : undefined
    }
  />
);
const base: RowProps = {
  who: "Raffaela Lindenbaum-Kaltenbrunner",
  people: [{ name: "Raffaela Lindenbaum", address: "raffaela@makersfest.example" }],
  subject: "Welcome on the other side",
  preview: "It made the final programme.",
  when: "Wed 16:35",
  file: "Has a file",
};

const CHIPS = [undefined, "king…", "king… sich… +1", "eagleventurefund.example"];
/** A foldable's list column or a middle-wide window's, a phone, and a pointer's list: the squares stand on line one. */
const DEVICE_ROWS: [Device, number[]][] = [
  ["fold", [270, 300, 340, 420]],
  ["phone", [320, 360, 390, 430]],
  ["desktop", [380, 420, 560, 760]],
];

/** What a person would see wrong on the line, in words; empty when it is sound. */
function faults(s: Seen): string[] {
  const out: string[] = [];
  const when = s.parts.find((p) => p.name === "when");
  if (!when) return ["no time is drawn"];
  if (when.cut) out.push("the time is cut");
  const inLine = [...s.parts].sort((a, b) => a.left - b.left);
  for (let i = 1; i < inLine.length; i++) {
    const [before, after] = [inLine[i - 1]!, inLine[i]!];
    if (after.left < before.right - 0.5) out.push(`${after.name} is drawn over ${before.name}`);
  }
  for (const part of s.parts)
    if (part.left < s.row.left - 0.5 || part.right > s.row.right + 0.5)
      out.push(`${part.name} leaves the row`);
  /* The name gives way first: the badge is cut only once the name is down to its few letters. */
  if (s.parts.find((p) => p.name === "mailbox")?.cut && s.whoEm > 3.2)
    out.push("the badge is cut before the name");
  return out;
}

describe("a row's first line at every width", () => {
  for (const [device, widths] of DEVICE_ROWS)
    for (const mailbox of CHIPS)
      it(`${device}: the time is whole and nothing overlaps beside ${mailbox ? `"${mailbox}"` : "no badge"}`, async () => {
        const wrong: string[] = [];
        for (const [width, count] of widths.flatMap((w) => [4, 9].map((n) => [w, n] as const))) {
          const s = await drawn({ ...base, mailbox, squares: squares(count, device) }, width, device);
          const names = s.parts.map(({ name }) => name);
          expect(names).toContain("file");
          expect(names).toContain("squares");
          for (const fault of faults(s)) wrong.push(`${width}px, ${count} squares: ${fault}`);
        }
        expect(wrong).toEqual([]);
      }, 120_000);

  it("keeps each place button clear of the standing action on Resurface", async () => {
    for (const label of ["Done", "Erledigt"]) {
      const places = ["News", "Ohbox", "Receipts"].map((id) => ({
        id,
        label: id,
        icon: "check" as const,
        onPress() {},
      }));
      const { placeGaps } = await drawn({ ...base, own: { label }, places }, 390, "desktop");
      expect(placeGaps).toHaveLength(3);
      for (const gap of placeGaps) expect(gap).toBeGreaterThan(0);
    }
  });

  it("a short badge stands whole on a phone and on a foldable's list column", async () => {
    for (const [device, width] of [
      ["fold", 320],
      ["phone", 390],
    ] as const) {
      const row = { ...base, file: undefined, mailbox: "king…", squares: squares(4) };
      const s = await drawn(row, width, device);
      const badge = s.parts.find((p) => p.name === "mailbox");
      expect(badge, `${device}: no badge`).toBeTruthy();
      expect(badge!.cut, `${device}: the short badge is cut`).toBe(false);
    }
  }, 120_000);
});

const bundles = new Map<string, string>();
async function mountList(contents: string) {
  const found = bundles.get(contents);
  if (found !== undefined) return found;
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents },
    loader: { ".woff2": "dataurl" },
    outdir: "out",
    bundle: true,
    write: false,
    jsx: "automatic",
    conditions: ["ohmail-source"],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const script = bundle.outputFiles[0]!.text;
  bundles.set(contents, script);
  return script;
}

type InteractiveBrowser = Awaited<ReturnType<typeof chromium.launch>>;
const engines = new Map<typeof chromium, InteractiveBrowser>();
async function interactive(engine: typeof chromium) {
  const existing = engines.get(engine);
  if (existing) return existing;
  const instance = await engine.launch();
  engines.set(engine, instance);
  return instance;
}
afterAll(async () => {
  await Promise.all([...engines.values()].map((instance) => instance.close()));
});

for (const engine of [chromium, webkit]) {
  it(`keeps the sender and filing buttons separate in News and Receipts in ${engine.name()}`, async () => {
    const script = await mountList(`
      import { createRoot } from "react-dom/client";
      import { Row, Rows } from "./packages/ui/src/mail/index.js";
      const record = action => document.body.dataset.action = action;
      const places = ["Ohbox", "Screener", "Spam"].map(id => ({
        id, label: id, icon: "check", onPress: () => record(id)
      }));
      createRoot(document.querySelector("main")).render(<Rows label="Mail">
        {["News", "Receipts"].map((name, index) =>
          <Row key={name} listing={{name}} stream cursor={!index} people={[]} places={places}
            who="A long sender name across the entire message list"
            when="14:35" amount={index ? "CHF 123.45" : undefined}
            subject="Open this letter" onOpen={() => record("open")} />)}
      </Rows>);
    `);
    const instance = await interactive(engine);
    const page = await instance.newPage();
    try {
      await page.setContent(
        `<!doctype html><html class="oh-root" data-device="desktop" data-touch="0" data-face="paper" data-scheme="light" data-icons="1"><style>${await entryCss("mail")}</style><body><main style="width:408px"></main></body></html>`,
      );
      await page.addScriptTag({ content: script });
      const rows = page.locator(".oh-row-slot");
      await rows.first().waitFor();
      expect(await rows.count()).toBe(2);
      for (const face of ["paper", "mono"]) {
        await page.evaluate((face) => (document.documentElement.dataset.face = face), face);
        await page.mouse.move(0, 0);
        for (const [index, row] of (await rows.all()).entries()) {
          if (index) await row.hover();
          const sender = (await row.locator(".oh-row-who").boundingBox())!;
          const buttons = row.locator("button[data-place-verb]");
          expect(await buttons.count()).toBe(3);
          const first = (await buttons.first().boundingBox())!;
          const stamp = (await row.locator(".oh-row-when, .oh-row-amount").boundingBox())!;
          // Line one keeps its whole width; the buttons stand under it, and line two ends before them.
          for (const above of [sender, stamp]) expect(above.y + above.height / 2).toBeLessThan(first.y);
          const second = (await row.locator(".oh-row-second").boundingBox())!;
          expect(second.x + second.width).toBeLessThanOrEqual(first.x);
          await page.mouse.click(sender.x + sender.width - 2, sender.y + sender.height / 2);
          expect(await page.locator("body").getAttribute("data-action")).toBe("open");
          await page.waitForTimeout(400);
          for (const button of await buttons.all()) {
            await button.click({ timeout: 3000 });
            expect(await page.locator("body").getAttribute("data-action")).toBe(
              await button.getAttribute("aria-label"),
            );
          }
          await row.locator(".oh-row-subject").click();
          expect(await page.locator("body").getAttribute("data-action")).toBe("open");
        }
      }
    } finally {
      await page.close();
    }
  }, 30000);

  it(`opens hovered Ohbox and Screener subjects without filing mail in ${engine.name()}`, async () => {
    const script = await mountList(`
      import { createRoot } from "react-dom/client";
      import { Row, Rows } from "./packages/ui/src/mail/index.js";
      const record = action => document.body.dataset.actions += action;
      const choices = ["Ohbox", "News", "Belege", "Aussortieren", "Spam"].map(word => ({
        word, id: word, shortcut: word[0], label: word, icon: "check", suggested: false,
        onPress: () => record("move")
      }));
      const common = {
        people: [], who: "Alex", when: "Mittwoch", preview: "Weitere Informationen",
        subject: "Unser gemeinsamer Ausflug am nächsten Wochenende",
        onOpen: () => record("open")
      };
      const turn = {label: "Erledigt", icon: "check", onPress: () => record("done")};
      const place = {word: "Unsicher", choices, choose: {label: "Auswählen"}};
      createRoot(document.querySelector("main")).render(<Rows label="Mail">
        <Row {...common} listing={{name:"Unread"}} onWhen={() => record("time")} unread places={choices.slice(1)} turn={turn} />
        <Row {...common} listing={{name:"Read"}} whenExpanded onWhen={() => record("time")} places={choices.slice(1)} />
        <Row {...common} listing={{name:"Waiting"}} place={place} />
      </Rows>);
    `);
    const instance = await interactive(engine);
    const page = await instance.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.setContent(
        `<!doctype html><html lang="de" class="oh-root" data-device="desktop" data-touch="0" data-face="paper" data-scheme="light" data-icons="1"><style>${await entryCss("mail")}</style><body data-actions=""><main style="width:420px"></main></body></html>`,
      );
      await page.addScriptTag({ content: script });
      const rows = page.locator(".oh-row-slot");
      await rows.first().waitFor();
      expect(await rows.count()).toBe(3);
      const waiting = rows.last();
      const time = waiting.locator(".oh-row .oh-row-when");
      const status = waiting.locator(".oh-row-beside .oh-row-place-word");
      const choices = waiting.locator(".oh-row-place-options");
      expect(await time.isVisible()).toBe(true);
      for (const input of ["keyboard", "pointer"]) {
        if (input === "keyboard") {
          await page.keyboard.press("Tab");
          await status.focus();
        } else {
          await status.blur();
          await waiting.hover();
        }
        await choices.locator("button:visible").first().waitFor();
        expect(await time.isVisible(), input).toBe(false);
        expect(await choices.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain("gradient");
        const first = choices.locator("button:visible").first();
        expect(await first.evaluate((el) => getComputedStyle(el).boxShadow)).toBe("none");
        const sender = (await waiting.locator(".oh-row .oh-row-who").boundingBox())!;
        const button = (await first.boundingBox())!;
        expect(button.x).toBeGreaterThanOrEqual(sender.x + sender.width);
        expect(Math.abs(button.y + button.height / 2 - sender.y - sender.height / 2)).toBeLessThanOrEqual(3);
      }
      await page.mouse.move(0, 0);
      expect(await time.isVisible()).toBe(true);
      for (const face of ["paper", "mono"]) {
        await page.evaluate((face) => (document.documentElement.dataset.face = face), face);
        for (const row of await rows.all()) {
          const box = (await row.boundingBox())!;
          if (face === "paper") expect(box.width).toBe(404);
          const subject = (await row.locator(".oh-row .oh-row-subject").boundingBox())!;
          const y = subject.y + subject.height / 2;
          for (const x of [box.x + box.width * 0.6, subject.x + subject.width - 12]) {
            expect(x).toBeLessThan(subject.x + subject.width);
            await page.mouse.move(x, y);
            await page.mouse.click(x, y);
          }
          const actions = page.locator("body");
          expect.soft(await actions.getAttribute("data-actions")).toBe("openopen");
          expect((await row.boundingBox())!.height).toBe(box.height);
          const time = row.locator(".oh-row-when[data-press]");
          if (await time.count()) {
            await time.click({ timeout: 3000 });
            expect.soft(await actions.getAttribute("data-actions")).toBe("openopentime");
          }
          await row.hover();
          await page.waitForTimeout(400);
          const buttons = row.locator("button.oh-row-verb, button.oh-row-place-option");
          expect(await buttons.count()).toBeGreaterThanOrEqual(4);
          const line = (await row.locator(".oh-row .oh-row-second").boundingBox())!;
          for (const button of await buttons.all()) {
            await page.evaluate(() => (document.body.dataset.actions = ""));
            const bounds = (await button.boundingBox())!;
            // Beside the subject at the end of its line, or over it on the sender's line: never on it.
            expect.soft(bounds.y + bounds.height <= subject.y || bounds.x >= line.x + line.width).toBe(true);
            await button.click({ timeout: 3000 });
            const done = (await button.getAttribute("aria-label")) === "Erledigt";
            expect(await actions.getAttribute("data-actions")).toBe(done ? "done" : "move");
          }
          await page.evaluate(() => (document.body.dataset.actions = ""));
        }
      }
    } finally {
      await page.close();
    }
  }, 30000);

  it(`takes a quick press for the row, also where the last one pressed and while picking, in ${engine.name()}`, async () => {
    const script = await mountList(`
      import { createRoot } from "react-dom/client";
      import { Row, Rows } from "./packages/ui/src/mail/index.js";
      const record = action => document.body.dataset.actions += action;
      const places = [{ id: "screened", label: "Screen out", icon: "screenout", onPress: () => record("move") }];
      const turn = { label: "Done", icon: "check", onPress: () => record("done") };
      const common = { people: [{ name: "Alex", address: "alex@people.test" }], who: "Alex", when: "14:35",
        subject: "One letter", onOpen: () => record("open"), places, turn };
      createRoot(document.querySelector("main")).render(<Rows label="Mail">
        <Row {...common} listing={{ name: "Plain" }} />
        <Row {...common} listing={{ name: "Picking" }}
          selection={{ label: "Select", active: true, onPress: (extend) => record(extend ? "extend" : "pick") }} />
      </Rows>);
    `);
    const browser = await engine.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(
        `<!doctype html><html class="oh-root" data-device="desktop" data-touch="0" data-face="paper" data-scheme="light" data-icons="1"><style>${await entryCss("mail")}</style><body data-actions=""><main style="width:420px"></main></body></html>`,
      );
      await page.addScriptTag({ content: script });
      const rows = page.locator(".oh-row-slot");
      await rows.first().waitFor();
      const said = () => page.locator("body").getAttribute("data-actions");
      const middle = async (row: number, name: string) => {
        const box = (await rows.nth(row).getByRole("button", { name }).boundingBox())!;
        return [box.x + box.width / 2, box.y + box.height / 2] as const;
      };
      const screen = await middle(0, "Screen out");
      await page.mouse.move(...screen);
      await page.waitForTimeout(400);
      await page.mouse.click(...screen);
      expect(await said()).toBe("move");
      // Gone and back at once: the place of the last press says nothing about this one.
      await page.mouse.move(600, 500);
      await page.mouse.move(...screen);
      await page.mouse.click(...screen);
      expect(await said()).toBe("moveopen");
      const done = await middle(1, "Done");
      await page.mouse.move(600, 500);
      await page.mouse.click(...done);
      await page.mouse.move(600, 500);
      await page.keyboard.down("Shift");
      await page.mouse.click(...done);
      await page.keyboard.up("Shift");
      expect(await said()).toBe("moveopenpickextend");
    } finally {
      await browser.close();
    }
  }, 30000);

  it(`opens the letter across the text and acts only inside a visible button in ${engine.name()}`, async () => {
    const script = await mountList(`
          import { createRoot } from "react-dom/client";
          import { Row, Rows } from "./packages/ui/src/mail/index.js";
          const record = action => document.body.dataset.actions += action;
          const places = ["Screen out", "News", "Receipts"].map(id => ({
            id, label: id, icon: "check", onPress: () => record("move")
          }));
          createRoot(document.querySelector("main")).render(<><Rows label="Mail">
            {["Done", "Erledigt", "quick", null].map(label => <Row key={label ?? "plain"}
              people={[]} who="Alex" subject="A long subject across the list column" when="Wednesday"
              onOpen={() => record("open")} places={places}
              quick={label === "quick" ? { label: "Erledigt", icon:"check", onPress: () => record("done") } : undefined}
              own={label && label !== "quick" ? { label, icon: "check", onPress: () => record("done") } : undefined}
            />)}
          </Rows>
          <Row people={[]} who="Alex" subject="A suggestion" preview="A preview"
            place={{word:"News",accept:{label:"News",onPress:()=>record("accept")}}}
            onOpen={()=>record("open")} />
          </>);
        `);
    const instance = await interactive(engine);
    const page = await instance.newPage({ hasTouch: true, viewport: { width: 1440, height: 900 } });
    try {
      await page.setContent(
        `<!doctype html><html class="oh-root" data-device="desktop" data-touch="0" data-face="paper" data-scheme="light" data-icons="1"><style>${await entryCss("mail")}</style><body data-actions=""><main style="width:420px"></main></body></html>`,
      );
      await page.addScriptTag({ content: script });
      const rows = page.locator(".oh-row-slot:has(.oh-row-quick) > .oh-row");
      await rows.first().waitFor();
      expect(await rows.count()).toBe(4);
      for (const row of await rows.all()) {
        const box = (await row.boundingBox())!;
        const y = box.y + box.height / 2;
        for (const fraction of [0.25, 0.5, 0.62]) {
          const x = box.x + fraction * box.width;
          await page.mouse.move(x, y);
          await page.mouse.click(x, y);
        }
        const button = row.locator("..").locator("button.oh-row-verb").filter({ visible: true }).first();
        const control = (await button.boundingBox())!;
        await page.mouse.click(box.x + box.width / 2, control.y + control.height / 2);
        await page.mouse.click(control.x - 2, control.y + control.height / 2);
        expect.soft(await page.locator("body").getAttribute("data-actions")).toBe("open".repeat(5));
        await page.evaluate(() => (document.body.dataset.actions = ""));
      }
      await page.locator("button[data-own]").first().click();
      await rows.last().hover();
      await page.waitForTimeout(400);
      await page.locator("button[data-place-verb]").last().click();
      expect(await page.locator("body").getAttribute("data-actions")).toBe("donemove");
      await page.evaluate(() => {
        document.documentElement.dataset.device = "phone";
        document.documentElement.dataset.touch = "1";
      });
      await page.setViewportSize({ width: 390, height: 844 });
      const chip = page.locator("button.oh-row-place-word");
      const bounds = (await chip.boundingBox())!;
      await page.touchscreen.tap(bounds.x - 4, bounds.y + bounds.height / 2);
      await chip.tap();
      expect(await page.locator("body").getAttribute("data-actions")).toBe("donemoveopenaccept");
    } finally {
      await page.close();
    }
  }, 30000);
}

for (const engine of [chromium, webkit]) {
  it(`mounts the list without forcing overflow layout and reveals the selected tab in ${engine.name()}`, async () => {
    const script = await mountList(`
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { ListHead } from "./packages/ui/src/mail/Lists/ListHead.js";
          const width = Object.getOwnPropertyDescriptor(Element.prototype, "scrollWidth");
          Object.defineProperty(Element.prototype, "scrollWidth", {get() {
            if (this.classList.contains("oh-listhead-run")) document.body.dataset.measured = "yes";
            return width.get.call(this);
          }});
          const tabs = <div style={{display:"flex",minWidth:800,justifyContent:"space-between"}}>
            <button>First</button><button aria-pressed="true">Selected</button>
          </div>;
          flushSync(()=>createRoot(document.querySelector("main")).render(<ListHead title="Mail" below={tabs}/>));
          document.body.dataset.duringMount = document.body.dataset.measured ?? "no";
        `);
    const instance = await interactive(engine);
    const page = await instance.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await page.setContent(
        `<!doctype html><html class="oh-root" data-device="phone" data-touch="1" data-face="paper" data-scheme="light"><style>${await entryCss("mail")}</style><body><main></main></body></html>`,
      );
      await page.addScriptTag({ content: script });
      expect.soft(await page.locator("body").getAttribute("data-during-mount")).toBe("no");
      const run = page.locator(".oh-listhead-run[data-less]");
      await run.waitFor({ timeout: 3000 });
      expect(
        await run.evaluate(
          (el) =>
            el.querySelector("button[aria-pressed]")!.getBoundingClientRect().right <=
            el.getBoundingClientRect().right + 1,
        ),
      ).toBe(true);
      await run.evaluate((el) => (el.scrollLeft = 0));
      await page.locator(".oh-listhead-run[data-more]:not([data-less])").waitFor({ timeout: 3000 });
    } finally {
      await page.close();
    }
  }, 30000);
}
