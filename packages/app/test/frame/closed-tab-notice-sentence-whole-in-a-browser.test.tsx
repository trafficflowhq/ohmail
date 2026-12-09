/**
 * THE CLOSED-TAB RECOVERY NOTICE, IN A REAL BROWSER. When a tab closed with a letter half written, the notice at
 * the foot says the whole sentence and offers the way back: "A message from a tab that closed unexpectedly is
 * back in Compose." beside Restore draft. In the pill the sentence stood on one line and the line ended at an
 * ellipsis — "A message from a tab clo…" on a desk, "A message from a tab tha…" on a phone, "Eine…" at 320 px in
 * German — while the press beside it stayed whole. jsdom has no cascade, so the notice's own markup is drawn and
 * laid out in Chromium under every sheet the product page loads, at each width the product answers at: the
 * sentence is drawn whole, and its press is still on screen.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Report } from "@ohmail/ui/base";
import en from "../../messages/write.en.json" with { type: "json" };
import de from "../../messages/write.de.json" with { type: "json" };
import { chromium, pageOf } from "../support/browser-page.js";

const NOTICE = (lang: "en" | "de", subject?: string) => {
  const compose = (lang === "en" ? en : de).compose;
  return renderToStaticMarkup(
    <Report multiline undo={{ label: compose.restoreDraft, onPress: () => undefined }}>
      {subject
        ? compose.recoveredFromClosedTabNamed.replace("{subject}", subject)
        : compose.recoveredFromClosedTab}
    </Report>,
  );
};

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

/** The notice as the browser draws it: what the sentence lost, and whether its press stands. */
async function drawn(lang: "en" | "de", width: number, height: number, subject?: string) {
  const tab = await browser!.newPage({ viewport: { width, height } });
  try {
    const root = `data-face="paper" data-scheme="light" data-device="${width < 480 ? "phone" : "desktop"}" data-touch="${
      width < 480 ? 1 : 0
    }"`;
    const rail = width < 480 ? "dock" : "words";
    const html = `<div class="fr-frame" data-rail="${rail}" style="--fr-listw:340px">
      <div class="fr-report">${NOTICE(lang, subject)}</div>
    </div>`;
    await tab.setContent(pageOf({ html, root: `lang="${lang}" ${root}` }, ""));
    await tab.evaluate(() => document.fonts.ready);
    return await tab.evaluate(() => {
      const report = document.querySelector(".oh-report");
      const said = report?.querySelector(".oh-report-said");
      const press = report?.querySelector(".oh-button");
      const box = (el: Element | null) => el?.getBoundingClientRect() ?? null;
      const reportBox = box(report);
      const pressBox = box(press);
      const saidBox = box(said);
      if (said) said.scrollTop = said.scrollHeight;
      return {
        scrolled: (said?.scrollTop ?? 0) > 0,
        reportTop: reportBox?.top ?? 0,
        pressInView: Boolean(pressBox && pressBox.top >= 0 && pressBox.bottom <= window.innerHeight),
        text: said?.textContent ?? "",
        /** What the ellipsis eats: the hidden overflow of the one-line sentence. */
        cut: said ? said.scrollWidth - said.clientWidth : -1,
        padded: Boolean(reportBox && saidBox && saidBox.top - reportBox.top >= 4),
        pressWhole: Boolean(reportBox && pressBox && pressBox.right <= reportBox.right + 1),
        pressBelow: Boolean(saidBox && pressBox && pressBox.top >= saidBox.bottom),
      };
    });
  } finally {
    await tab.close();
  }
}

describe("the closed-tab recovery notice", () => {
  for (const lang of ["en", "de"] as const) {
    it(`keeps a long subject readable above the dock in ${lang}`, async () => {
      const subject = "Weekly plans and ideas. ".repeat(24).trim();
      const notice = await drawn(lang, 320, 560, subject);
      expect(notice.reportTop).toBeGreaterThanOrEqual(280);
      expect(notice.pressInView).toBe(true);
      expect(notice.text).toContain(subject);
      expect(notice.scrolled).toBe(true);
    });

    const tail = lang === "en" ? "Compose" : "Schreiben";
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
      [320, 560],
    ]) {
      it(`draws the whole sentence beside its press at ${width} px, in ${lang}`, async () => {
        const notice = await drawn(lang, width, height);
        expect(notice.text, "the notice's words").toContain(tail);
        expect(notice.cut, `sentence "${notice.text}"`).toBeLessThanOrEqual(1);
        expect(notice.padded).toBe(true);
        if (width < 480) expect(notice.pressBelow).toBe(true);
        expect(notice.pressWhole, "the Restore draft press is cut off").toBe(true);
      });
    }
  }
});
