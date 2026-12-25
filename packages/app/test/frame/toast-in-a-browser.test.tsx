import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Report } from "@ohmail/ui/base";
import { chromium, pageOf } from "../support/browser-page.js";

it.each([
  ["en", "Undo"],
  ["de", "Rückgängig"],
])("keeps %s reports and their action inline", async (lang, label) => {
  const browser = await chromium.launch();
  try {
    const tab = await browser.newPage();
    const message = "Long sender ".repeat(25);
    const html =
      renderToStaticMarkup(<Report undo={{ label, onPress: () => undefined }}>{message}</Report>) +
      '<div class="toast oh-toast on"><span>' +
      message +
      '</span><button class="toast-act oh-toast-act">' +
      label +
      "</button></div>";
    for (const width of [1440, 360, 390, 412]) {
      const phone = width < 640;
      await tab.setViewportSize({ width, height: 800 });
      await tab.setContent(
        pageOf(
          {
            html: "<main>" + html + "</main>",
            root: `lang="${lang}" data-face="paper" data-device="${phone ? "phone" : "desktop"}"`,
          },
          "",
        ),
      );
      for (const row of await tab.locator(".oh-report,.toast").all()) {
        const size = await row.evaluate((el) => {
          const box = el.getBoundingClientRect(),
            text = el.firstElementChild!.getBoundingClientRect(),
            button = el.lastElementChild!.getBoundingClientRect();
          return {
            width: box.width,
            height: text.height,
            inline:
              button.left >= text.right - 1 &&
              button.right <= box.right + 1 &&
              button.top < text.bottom &&
              button.bottom > text.top,
          };
        });
        expect.soft(size.width).toBeLessThanOrEqual(Math.min(width, 720));
        // Two lines, and on the phone a third beside Undo.
        expect.soft(size.height).toBeLessThanOrEqual(phone ? 54 : 36);
        expect.soft(size.inline).toBe(true);
      }
    }
  } finally {
    await browser.close();
  }
});

import { readFileSync } from "node:fs";
import { createTranslator } from "use-intl/core";
import english from "../../messages/screener.en.json";
import german from "../../messages/screener.de.json";
import writeEn from "../../messages/write.en.json";
import writeDe from "../../messages/write.de.json";
import { REPO } from "../support/browser-page.js";
import { reportSender } from "@ohmail/app-logic/press/routing-undo";
import { sentCopyReport } from "@ohmail/app-logic/writing/mail-send";

it.each([
  ["en", "Undo", english, writeEn],
  ["de", "Rückgängig", german, writeDe],
] as const)(
  "shows all %s outcomes and leaves reader actions reachable",
  async (locale, label, messages, write) => {
    const t = createTranslator({ locale, messages: { ...messages, ...write } });
    const font = readFileSync(REPO + "/packages/tokens/fonts/hanken-latin.woff2").toString("base64");
    const browser = await chromium.launch();
    try {
      const tab = await browser.newPage();
      for (const width of [390, 1024, 1280]) {
        const phone = width === 390;
        const sender = reportSender("Ada Lovelace");
        const place = "Ohbox";
        const words = [
          t("screening.toastPressRuled", { sender, place, count: 1 }),
          t("screening.toastPressRuled", { sender, place, count: 0 }),
          t("screening.toastAlreadyRuledRetro", { sender, place, count: 6 }),
          t("screener.toastSpam", { target: sender, unsub: "sends" }),
          sentCopyReport(t("reply.toastSentAndDone"), t("sentCopy.waitingUntil", { time: "15:30" })),
          t("screening.toastAlreadyRuledRetro", { sender, place, count: 0 }),
          t("screening.toastCheckingOlder", { place, count: 0 }),
          t("screening.toastPressRuled", { sender: reportSender("Alexandra Montgomery"), place, count: 6 }),
        ];
        await tab.setViewportSize({ width, height: 800 });
        const report = renderToStaticMarkup(
          <Report undo={{ label, keyHint: "z", onPress: () => undefined }}>{words[0]!}</Report>,
        );
        const html =
          '<div class="fr-root"><div class="fr-frame" data-rail="' +
          (phone ? "dock" : "wide") +
          '"><div class="fr-reading"><div id="actions"><button>Reply</button><button>Forward</button></div></div><div class="fr-report"' +
          (phone ? "" : " data-reader") +
          ">" +
          report +
          '</div></div></div><div class="toast oh-toast on"><span></span><button class="toast-act oh-toast-act">' +
          label +
          "</button></div>";
        await tab.setContent(
          pageOf(
            { html, root: 'lang="' + locale + '" data-device="' + (phone ? "phone" : "desktop") + '"' },
            `
        @font-face {font-family:"Hanken Grotesk";src:url(data:font/woff2;base64,${font});font-weight:100 900;}
        body.today,button {font-family:"Hanken Grotesk";} .fr-root {--fr-rail:180px;--edge:12px;--gap:12px;}
        #actions {position:absolute;bottom:20px;left:49%;display:flex} #actions button {height:40px}
        .toast {visibility:hidden}
      `,
          ),
        );
        await tab.evaluate(async () => {
          await document.fonts.ready;
        });
        for (const word of words) {
          const hidden = await tab.evaluate((text) => {
            const clipped: string[] = [];
            for (const selector of [".oh-report-said", ".oh-toast span"]) {
              const node = document.querySelector<HTMLElement>(selector)!;
              node.textContent = text;
              if (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1)
                clipped.push(selector);
            }
            return clipped;
          }, word);
          expect.soft(hidden, width + " " + word).toEqual([]);
        }
        if (!phone) {
          for (const undo of [true, false]) {
            const hits = await tab.evaluate(
              ({ undo, text }) => {
                document.querySelector(".oh-report-said")!.textContent = text;
                if (!undo) document.querySelector(".oh-report button")!.remove();
                return Array.from(document.querySelectorAll("#actions button"), (button) => {
                  const r = button.getBoundingClientRect();
                  return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === button;
                });
              },
              { undo, text: undo ? words[0]! : t("screening.toastRoutingUndoneRules") },
            );
            expect.soft(hits, "reader controls at " + width).toEqual([true, true]);
          }
        }
      }
    } finally {
      await browser.close();
    }
  },
);
