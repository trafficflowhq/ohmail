/**
 * THE KIT'S SHAPES DO NOT HANG ON THE ORDER ITS SHEETS ARRIVE IN. A production bundle may put the kit's first sheet
 * (`base.css`, where a control and a line of text start from nothing) after the parts' own sheets: Next merges the
 * sheets of a page's chunks as it sees fit. On the live web that once turned the round verbs of the reader's panel and
 * the Mailboxes buttons square in the oh face, while the panel around them stayed round. So each case draws the parts
 * twice in Chromium: with the sheets in the entry's own order, and with the kit's base (its first sheet and its
 * primitives' sheets, what the web's mailbox page loads up front) again after everything, as the web puts it; and reads
 * what the browser computed.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch } from "../../../../test/compare/render.mjs";
import { Button, Seg } from "../../src/base/index.js";
import { ActionPanel, MessageHead, RailEntry } from "../../src/mail/index.js";
import { DEVICES, entryCss, fontsCss } from "../compare/harness.js";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof launch>> | null = null;
beforeAll(async () => {
  browser = await launch(chromium);
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

const KIT_FIRST = readFileSync(resolve(process.cwd(), "packages/ui/src/base/base.css"), "utf8");
/** What the web's mailbox page loads before its shell: the kit's base entry, its first sheet and its primitives. */
const baseLast = async () => `<style>${KIT_FIRST}</style><style>${await entryCss("base")}</style>`;

/** The Reader's panel and the Mailboxes buttons as the app draws them, and the kit's own buttons. */
const parts = (
  <div style={{ display: "grid", gap: 24, padding: 24, justifyItems: "start" }}>
    <ActionPanel
      label="Message"
      keysShown
      items={[
        { id: "reply", label: "Reply", icon: "reply", kind: "ink", rank: 0, keyHint: "R" },
        { id: "forward", label: "Forward", icon: "forward", rank: 0 },
        { id: "later", label: "Later", icon: "later", rank: 0 },
        { id: "unread", label: "Mark unread", icon: "unread", rank: 0, apart: true },
      ]}
      more={{ label: "More", behind: true }}
    />
    <ActionPanel
      label="Mailboxes"
      items={[
        { id: "add", label: "Add a mailbox", icon: "plus", kind: "ink", rank: 0 },
        { id: "again", label: "Run setup again", icon: "pull", kind: "soft", rank: 0 },
        { id: "outlook", label: "Connect Outlook", rank: 0 },
      ]}
    />
    <span>
      <Button>Save</Button>
      <Button kind="two">Cancel</Button>
      <Button kind="quiet">Skip</Button>
      <Button kind="two" size="s">
        Small
      </Button>
      <Button kind="two" size="l">
        Large
      </Button>
    </span>
    <nav className="oh-rail">
      <RailEntry kind="place" icon="ohbox" current keyHint="1" keyShown count="2">
        Ohbox
      </RailEntry>
    </nav>
    <Seg
      label="Theme"
      value="light"
      options={[
        { value: "light", label: "Light" },
        { value: "dark", label: "Dark" },
      ]}
    />
  </div>
);

type Face = "paper" | "mono";

const PROPS = [
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin-top",
  "margin-right",
  "background-color",
  "border-top-width",
  "font-size",
  "font-weight",
  "color",
  "display",
] as const;

/** Every control, line of text and icon the kit starts from nothing: its key, and the values the browser computed. */
const resting = new Map<string, Record<string, string>[]>();
async function read(face: Face, kitLast: boolean, focus?: string) {
  const key = JSON.stringify([face, kitLast]);
  const cached = resting.get(key);
  if (!focus && cached) return cached;
  const root = {
    "data-face": face,
    "data-scheme": "light",
    ...DEVICES.desktop.root,
    "data-icons": "1",
    "data-rm": "1",
  };
  const attrs = Object.entries(root)
    .map(([k, v]) => ` ${k}="${v}"`)
    .join("");
  const [width, height] = DEVICES.desktop.window;
  const tab = await browser!.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
  try {
    await tab.setContent(`<!doctype html><html lang="en"${attrs}><head><meta charset="utf-8">
<style>${await fontsCss()}</style><style>${await entryCss("mail")}</style>${kitLast ? await baseLast() : ""}
<style>html,body{margin:0}</style></head><body><div class="oh-root">${renderToStaticMarkup(parts)}</div></body></html>`);
    await tab.evaluate(() => document.fonts.ready);
    if (focus) {
      await tab.keyboard.press("Shift");
      await tab.focus(focus);
    }
    const result = await tab.evaluate(
      (props) => {
        const seen = [...document.querySelectorAll<Element>(".oh-control, .oh-text, .oh-icon, .oh-key")];
        return seen.map((el, i) => {
          const look = getComputedStyle(el);
          const key =
            `${i} ${el.getAttribute("class") ?? ""} ${el.getAttribute("data-id") ?? el.textContent ?? ""}`.trim();
          return { key, ...Object.fromEntries(props.map((p) => [p, look.getPropertyValue(p)])) } as Record<
            string,
            string
          >;
        });
      },
      PROPS as unknown as string[],
    );
    if (!focus) resting.set(key, result);
    return result;
  } finally {
    await tab.close();
  }
}

const verbs = (seen: Record<string, string>[], id: string) =>
  seen.find((s) => s.key.includes("oh-actionpanel-verb") && s.key.endsWith(id))!;

describe("the kit's shapes, whatever order a bundle puts its sheets in", () => {
  it.each(["paper", "mono"] as const)(
    "in %s, every control reads the same with the kit's first sheet first or last",
    async (face) => {
      const first = await read(face, false);
      const last = await read(face, true);
      expect(first.length).toBeGreaterThan(10);
      expect(last).toEqual(first);
    },
    120_000,
  );

  it.each([false, true])(
    "in the oh face the panel's verbs and the buttons are round (kit sheet last: %s)",
    async (kitLast) => {
      const seen = await read("paper", kitLast);
      for (const id of ["reply", "forward", "later", "unread", "add", "again", "outlook"])
        expect(verbs(seen, id)["border-top-left-radius"], id).toBe("999px");
      const buttons = seen.filter((s) => / oh-button\b/.test(` ${s.key}`) || s.key.includes(" oh-button "));
      expect(buttons.length).toBe(5);
      for (const b of buttons) expect(b["border-top-left-radius"], b.key).toBe("999px");
      /* The panel's own padding beside its word: not the reset's nothing. */
      expect(verbs(seen, "forward")["padding-left"]).not.toBe("0px");
    },
    120_000,
  );

  it.each([false, true])(
    "in the oh face a verb the keys reached keeps its round corner (kit sheet last: %s)",
    async (kitLast) => {
      const seen = await read("paper", kitLast, ".oh-actionpanel-verb[data-id='forward']");
      expect(verbs(seen, "forward")["border-top-left-radius"]).toBe("999px");
    },
    120_000,
  );

  it.each([false, true])(
    "in Mono the same verbs and buttons are square (kit sheet last: %s)",
    async (kitLast) => {
      const seen = await read("mono", kitLast);
      for (const id of ["reply", "forward", "add", "again", "outlook"])
        expect(verbs(seen, id)["border-top-left-radius"], id).toBe("0px");
    },
    120_000,
  );
});

/* A News card a phone wide, its recipients' line naming the person's own address, as the signed-in web draws it. */
const newsCard = (
  <div data-stream-phone-list="">
    <div data-stream-window="">
      <div
        data-stream-item=""
        style={{ width: 374, containerType: "inline-size", containerName: "stream-card" }}
      >
        <article className="oh-message">
          <MessageHead
            preview
            sender={{ name: "Budget Weekly 65", address: "news@schedule-65.example.com" }}
            menu={{ label: "Message" }}
            stamp={{ when: "21:57", full: false, title: "21:57" }}
            to={[
              { word: "to", people: [{ name: "you (ava@own-verify.example)", own: true, textOnly: true }] },
            ]}
            details={{ label: "details", open: false, lines: [] }}
          />
        </article>
      </div>
    </div>
  </div>
);

async function newsHead(kitLast: boolean, touch: "0" | "1") {
  const card = newsCard;
  const root = {
    "data-face": "paper",
    "data-scheme": "light",
    ...DEVICES.phone.root,
    "data-touch": touch,
    "data-icons": "1",
    "data-rm": "1",
  };
  const attrs = Object.entries(root)
    .map(([k, v]) => ` ${k}="${v}"`)
    .join("");
  const tab = await browser!.newPage({ viewport: { width: 390, height: 664 }, reducedMotion: "reduce" });
  try {
    await tab.setContent(`<!doctype html><html lang="en"${attrs}><head><meta charset="utf-8">
<style>${await fontsCss()}</style><style>${await entryCss("mail")}</style>${kitLast ? await baseLast() : ""}
<style>html,body{margin:0}</style></head><body><div class="oh-root">${renderToStaticMarkup(card)}</div></body></html>`);
    await tab.evaluate(() => document.fonts.ready);
    return await tab.evaluate(() => {
      const box = (q: string) => document.querySelector(q)!.getBoundingClientRect();
      const address = box(".oh-messagehead-address");
      const to = box(".oh-messagehead-to");
      return { addressAboveTo: address.width > 0 && address.bottom <= to.top + 1 };
    });
  } finally {
    await tab.close();
  }
}

/* Under a pointer (a desktop window a phone wide) the head once kept the desktop's rows: the sender's address took
   three lines and the recipients' line was drawn over it. */
describe("a News card's head a phone wide, under a finger or a pointer, whatever order the sheets arrive in", () => {
  it.each([
    [false, "1"],
    [true, "1"],
    [false, "0"],
    [true, "0"],
  ] as const)(
    "keeps the sender's address clear of the recipients' line (kit sheet last: %s, touch %s)",
    async (kitLast, touch) => {
      expect(await newsHead(kitLast, touch)).toEqual({ addressAboveTo: true });
    },
    120_000,
  );
});
