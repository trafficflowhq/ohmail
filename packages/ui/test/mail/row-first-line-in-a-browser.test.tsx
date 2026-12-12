/**
 * A ROW'S FIRST LINE NEVER COLLIDES. The sender, the mailbox badge, the squares, the paper-clip and the time share
 * one line of a list that can be very narrow (a foldable's list column). Whatever the width, the time stands whole
 * inside the row, nothing is drawn over anything else, and the sender's name is what gives way first.
 * Drawn in Chromium with the mail entry's own sheets and faces.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch } from "../../../../test/compare/render.mjs";
import { ReadSquares, Row, Rows, type RowProps } from "../../src/mail/index.js";
import { DEVICES, entryCss, fontsCss, type Device } from "../compare/harness.js";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof launch>> | null = null;
beforeAll(async () => {
  browser = await launch(chromium);
}, 120_000);
afterAll(async () => {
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

async function drawn(props: RowProps, width: number, device: Device): Promise<Seen> {
  const root = { "data-face": "paper", "data-scheme": "light", ...DEVICES[device].root, "data-icons": "1" };
  const attrs = Object.entries(root)
    .map(([k, v]) => ` ${k}="${v}"`)
    .join("");
  const [w, h] = DEVICES[device].window;
  const tab = await browser!.newPage({ viewport: { width: w, height: h } });
  try {
    await tab.setContent(`<!doctype html><html lang="en" class="oh-root"${attrs}><head><meta charset="utf-8">
<style>${await fontsCss()}</style><style>${await entryCss("mail")}</style><style>html,body{margin:0}</style></head>
<body><div style="width:${width}px">${renderToStaticMarkup(
      <Rows label="Mail">
        <Row {...props} />
      </Rows>,
    )}</div></body></html>`);
    await tab.evaluate(() => document.fonts.ready);
    return (await tab.evaluate(seen)) as Seen;
  } finally {
    await tab.close();
  }
}

const squares = (count: number) => (
  <ReadSquares squares={Array.from({ length: count }, () => "read" as const)} axis="row" label="" />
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
/** A foldable's list column (its squares stand beside the preview), a phone, and a pointer's list. */
const DEVICE_ROWS: [Device, boolean, number[]][] = [
  ["fold", true, [270, 300, 340, 420]],
  ["phone", false, [320, 360, 390, 430]],
  ["desktop", false, [380, 420, 560, 760]],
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
  for (const [device, squaresBelow, widths] of DEVICE_ROWS)
    for (const mailbox of CHIPS)
      it(`${device}: the time is whole and nothing overlaps beside ${mailbox ? `"${mailbox}"` : "no badge"}`, async () => {
        const wrong: string[] = [];
        for (const [width, count] of widths.flatMap((w) => [4, 9].map((n) => [w, n] as const))) {
          const s = await drawn({ ...base, mailbox, squares: squares(count), squaresBelow }, width, device);
          const names = s.parts.map(({ name }) => name);
          expect(names).toContain("file");
          if (!squaresBelow) expect(names).toContain("squares");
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
    for (const [device, width, squaresBelow] of [
      ["fold", 270, true],
      ["phone", 390, false],
    ] as const) {
      const row = { ...base, file: undefined, mailbox: "king…", squares: squares(4), squaresBelow };
      const s = await drawn(row, width, device);
      const badge = s.parts.find((p) => p.name === "mailbox");
      expect(badge, `${device}: no badge`).toBeTruthy();
      expect(badge!.cut, `${device}: the short badge is cut`).toBe(false);
    }
  }, 120_000);
});
