/**
 * The list column on a tablet is narrow, and the release confirmation carries the whole sender name into its third
 * line beside Undo. The two-line cap cuts the sender away; the anchor must let the third line stand, and only there.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { createTranslator } from "use-intl/core";
import { expect, it } from "vitest";
import { Report } from "@ohmail/ui/base";
import english from "../../messages/screener.en.json";
import { reportSender } from "@ohmail/app-logic/press/routing-undo";
import { chromium, pageOf, REPO } from "../support/browser-page.js";

it("lets the list-anchored release report say the whole sender", async () => {
  const t = createTranslator({ locale: "en", messages: english });
  const font = readFileSync(REPO + "/packages/tokens/fonts/hanken-latin.woff2").toString("base64");
  const release = t("screener.toastReleasedRuled", { count: 9, dest: "News", sender: "Greenmail Digest" });
  const press = t("screening.toastPressRuled", {
    count: 5,
    place: "Screened out",
    sender: reportSender("Bike"),
  });
  const restored = t("screener.toastSendersRestored", { count: 1 });
  const report = renderToStaticMarkup(
    <Report undo={{ label: "Undo", onPress: () => undefined }}>{release}</Report>,
  );
  const html = "<div data-report-wrap>" + report + '</div><div class="plain">' + report + "</div>";
  const browser = await chromium.launch();
  try {
    const tab = await browser.newPage();
    await tab.setViewportSize({ width: 820, height: 1180 });
    await tab.setContent(
      pageOf(
        { html, root: 'lang="en" data-device="desktop"' },
        `@font-face {font-family:"Hanken Grotesk";src:url(data:font/woff2;base64,${font});font-weight:100 900;}
        body.today,button {font-family:"Hanken Grotesk";}`,
      ),
    );
    await tab.evaluate(async () => {
      await document.fonts.ready;
    });
    // Widen each report so the words keep the 186 px the list column gives them.
    const room = await tab.evaluate(() => {
      const widths: number[] = [];
      for (const scope of ["[data-report-wrap]", ".plain"]) {
        const row = document.querySelector<HTMLElement>(scope + " .oh-report")!;
        row.style.width = "480px";
        const words = row.querySelector<HTMLElement>(".oh-report-said")!;
        row.style.width = row.offsetWidth + (186 - words.clientWidth) + "px";
        if (words.clientWidth !== 186) row.style.width = row.offsetWidth - (words.clientWidth - 186) + "px";
        widths.push(words.clientWidth);
      }
      return widths;
    });
    expect(room).toEqual([186, 186]);

    const said = await tab.evaluate((text) => {
      const node = document.querySelector<HTMLElement>("[data-report-wrap] .oh-report-said")!;
      node.textContent = text;
      return { clipped: node.scrollHeight > node.clientHeight + 1, height: node.clientHeight };
    }, release);
    expect.soft(said.clipped, "the release sentence keeps the whole sender").toBe(false);

    const undo = await tab.evaluate(() => {
      const row = document.querySelector<HTMLElement>("[data-report-wrap] .oh-report")!;
      const button = row.querySelector<HTMLElement>("button")!;
      const box = row.getBoundingClientRect();
      const hit = button.getBoundingClientRect();
      const point = document.elementFromPoint(hit.left + hit.width / 2, hit.top + hit.height / 2);
      return {
        within:
          hit.left >= box.left &&
          hit.right <= box.right + 1 &&
          hit.top >= box.top &&
          hit.bottom <= box.bottom + 1,
        hittable: point !== null && (point === button || button.contains(point)),
      };
    });
    expect.soft(undo.within, "Undo stays inside the pill").toBe(true);
    expect.soft(undo.hittable, "Undo takes a press").toBe(true);

    // The same slot: the pending rule of a screening press must fit too.
    const pending = await tab.evaluate((text) => {
      const node = document.querySelector<HTMLElement>("[data-report-wrap] .oh-report-said")!;
      node.textContent = text;
      return node.scrollHeight <= node.clientHeight + 1;
    }, press);
    expect.soft(pending, "the pending rule fits").toBe(true);

    // A short confirmation still stands on one line.
    const short = await tab.evaluate((text) => {
      const node = document.querySelector<HTMLElement>("[data-report-wrap] .oh-report-said")!;
      node.textContent = text;
      return { tall: node.clientHeight > parseFloat(getComputedStyle(node).lineHeight) + 1 };
    }, restored);
    expect.soft(short.tall, "a short sentence stays on one line").toBe(false);

    // The same report outside the list anchor keeps its current line cap.
    const capped = await tab.evaluate((text) => {
      const node = document.querySelector<HTMLElement>(".plain .oh-report-said")!;
      node.textContent = text;
      return node.scrollHeight > node.clientHeight + 1;
    }, release);
    expect(capped, "outside the anchor the cap stands").toBe(true);
  } finally {
    await browser.close();
  }
});
