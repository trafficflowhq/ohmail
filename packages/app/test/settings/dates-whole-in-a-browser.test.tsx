/**
 * A DATE IS NEVER CUT. A settings line and a row of the menu end in an ellipsis where the words do not fit, and on a
 * phone the end of the words is the date. Every state of the account panes that says a date, About, the menu's plan row
 * and the list of letters that ask are laid out in Chromium at phone width, from the usual text size to the largest, in
 * both languages: each date stands whole inside the window and inside every box that clips, and so does the last of a
 * letter's answers.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WaitingSend } from "@ohmail/client-engine";
import { dateTimeStamp } from "@ohmail/app-logic/text/format";
import { AskingSendsOf } from "../../src/mail/ground/AskingSends.js";
import { AboutPane, aboutStates } from "../../src/settings/about/index.js";
import type { SettingsPane } from "../../src/settings/contract.js";
import { PaneRow } from "../../src/settings/PaneRow.js";
import { usePlanLine } from "../../src/settings/values.js";
import { fillOver, TextProvider, type Messages } from "../../src/text/index.js";
import { ACCOUNT_WORDS, accountStatesIn, type Lang } from "../states/account-states.js";
import { chromium, pageOf } from "../support/browser-page.js";
import aboutDe from "../../messages/settings-about.de.json" with { type: "json" };
import aboutEn from "../../messages/settings-about.en.json" with { type: "json" };
import writeDe from "../../messages/write.de.json" with { type: "json" };
import writeEn from "../../messages/write.en.json" with { type: "json" };

const EN: Messages = { ...ACCOUNT_WORDS.en, ...aboutEn, ...writeEn };
const WORDS: Readonly<Record<Lang, Messages>> = {
  en: EN,
  de: fillOver(EN, { ...ACCOUNT_WORDS.de, ...aboutDe, ...writeDe }),
};
/** "18 Nov 2026", "26. November 2026", "18.11.2026", with or without a time after it. */
const DATE = String.raw`(?:\d{1,2}\.? \p{L}+ 20\d\d|\d\d\.\d\d\.20\d\d)(?:, \d\d:\d\d)?`;
/** The last answer of a letter that asks. */
const DISCARD: Readonly<Record<Lang, string>> = {
  en: writeEn.write.asks.discard,
  de: writeDe.write.asks.discard,
};

type Browser = Awaited<ReturnType<typeof chromium.launch>>;
let browser: Browser | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

const about = aboutStates({ lines: ["The Publisher Ltd"], address: "help@example.org" }, "").several.model;
const plan: SettingsPane = {
  id: "billing",
  group: "account",
  icon: "card",
  label: { said: "Subscription" },
  listed: () => true,
  Body: () => null,
  useSummary: () =>
    usePlanLine({ plan: "plus", interval: "month", state: "past_due", graceUntil: "2027-01-28T10:00:00Z" }),
};

const asking = {
  id: "a",
  key: "a",
  at: Date.parse("2026-09-23T13:02:00Z"),
  mutation: {
    subject: "Re: Glaze delivery",
    to: [{ name: "Giulia Conti", address: "giulia@example.org" }],
  },
} as unknown as WaitingSend;
const nothing = () => {};

/** What is drawn under each name: the account panes' states that say a date, and the three others. */
function drawnIn(lang: Lang): [string, string][] {
  const html = (node: ReactNode) =>
    renderToStaticMarkup(
      <TextProvider locale={lang} messages={WORDS[lang]} timeZone="Europe/Zurich">
        {node}
      </TextProvider>,
    );
  const panes = accountStatesIn(lang).map((state): [string, string] => [
    state.id,
    html(state.draw({ factor: () => null, qr: () => null })),
  ]);
  return [
    ...panes,
    ["about", html(<AboutPane model={about} />)] as [string, string],
    ["menu", html(<PaneRow pane={plan} name="Subscription" open={false} onOpen={() => {}} />)] as [
      string,
      string,
    ],
    [
      "asks",
      html(
        <AskingSendsOf
          open
          onClose={nothing}
          sends={[asking]}
          when={(at) => dateTimeStamp(new Date(at), "Europe/Zurich", lang)}
          onSend={nothing}
          onEdit={nothing}
          onDiscard={nothing}
        />,
      ),
    ] as [string, string],
  ].filter(([, markup]) => new RegExp(DATE, "u").test(markup));
}

describe.each(["en", "de"] as const)("in %s, at phone width", (lang) => {
  it.each([1, 1.25, 1.5])(
    "every date is whole at text size %s",
    async (size) => {
      const drawn = drawnIn(lang);
      expect(drawn.map(([name]) => name)).toEqual(
        expect.arrayContaining(["about", "menu", "asks", "storage.heldUntil", "billing.trial"]),
      );
      const root = `data-scheme="light" data-device="phone" data-touch="1" style="zoom:${size};--ui-zoom:${size}"`;
      const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
      const found: Record<string, { said: string; cut: number }[]> = {};
      try {
        for (const [name, markup] of drawn) {
          const html = `<div class="oh-root" style="padding:0 16px;overflow:auto">${markup}</div>`;
          await page.setContent(pageOf({ html, root }));
          await page.evaluate(() => {
            /* A dialog is laid out over the window, as its own press opens it. */
            for (const dialog of document.querySelectorAll("dialog")) {
              dialog.removeAttribute("open");
              dialog.showModal();
            }
            return document.fonts.ready;
          });
          found[name] = await page.evaluate((pattern) => {
            const out: { said: string; cut: number }[] = [];
            const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            for (let node = nodes.nextNode() as Text | null; node; node = nodes.nextNode() as Text | null) {
              if (!node.parentElement!.checkVisibility()) continue;
              for (const match of node.data.matchAll(new RegExp(pattern, "gu"))) {
                const range = document.createRange();
                range.setStart(node, match.index);
                range.setEnd(node, match.index + match[0].length);
                const lines = [...range.getClientRects()];
                /** How far the date stands outside the window's sides or a box that clips, and all of it when not drawn. */
                let cut = lines.length === 0 ? Infinity : 0;
                const against = (left: number, right: number) => {
                  for (const line of lines) cut = Math.max(cut, left - line.left, line.right - right);
                };
                against(0, innerWidth);
                for (let box = node.parentElement; box && box !== document.body; box = box.parentElement) {
                  const { overflowX, overflowY } = getComputedStyle(box);
                  if (overflowX === "visible") continue;
                  const at = box.getBoundingClientRect();
                  against(at.left, at.right);
                  if (overflowY === "hidden" || overflowY === "clip")
                    for (const line of lines) cut = Math.max(cut, line.bottom - at.bottom - line.height / 3);
                }
                out.push({ said: node.data, cut: Math.round(cut) });
              }
            }
            return out;
          }, `${DATE}|${DISCARD[lang]}`);
        }
      } finally {
        await page.close();
      }
      expect(found.asks!.map(({ said }) => said)).toContain(DISCARD[lang]);
      for (const [name, dates] of Object.entries(found)) {
        expect(dates.length, `${name} draws no date`).toBeGreaterThan(0);
        for (const { said, cut } of dates) expect(cut, `${name}: "${said}"`).toBeLessThanOrEqual(1);
      }
    },
    120_000,
  );
});
