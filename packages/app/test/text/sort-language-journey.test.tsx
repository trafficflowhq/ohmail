/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { createElement as h, type ReactNode } from "react";
import { afterEach, expect, it } from "vitest";
import { TextProvider, useText } from "../../src/text/reader.js";
import { fillOver, type Messages } from "../../src/text/fill.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };
import searchDe from "../../messages/search.de.json" with { type: "json" };

/*
 * Switching language with the search list open must keep the drawn order and say its name in the language on
 * screen. Twenty rounds: two forced orders, then a fixed-seed draw; each round shows english, german, german
 * with that sort leaf blanked, german again, english again.
 */

afterEach(cleanup);

const EN = searchEn as Messages;
const DE = searchDe as Messages;

const PICKS = ["date_desc", "date_asc", "mailbox", "sender"] as const;
type Sort = (typeof PICKS)[number];

const SEED = 103;
let seedState = SEED;
function draw(choices: number): number {
  seedState = (Math.imul(seedState, 1664525) + 1013904223) >>> 0;
  return Math.floor((seedState / 4294967296) * choices);
}

/* Independent literals: what the sentence must read, written out, never taken from a catalogue. */
const SENTENCE: Record<Sort, { en: string; de: string; deOverEnglishName: string }> = {
  date_desc: {
    en: "Sorted by Newest first",
    de: "Sortiert nach Neueste zuerst",
    deOverEnglishName: "Sortiert nach Newest first",
  },
  date_asc: {
    en: "Sorted by Oldest first",
    de: "Sortiert nach Älteste zuerst",
    deOverEnglishName: "Sortiert nach Oldest first",
  },
  mailbox: {
    en: "Sorted by Mailbox",
    de: "Sortiert nach Postfach",
    deOverEnglishName: "Sortiert nach Mailbox",
  },
  sender: {
    en: "Sorted by Sender",
    de: "Sortiert nach Absender",
    deOverEnglishName: "Sortiert nach Sender",
  },
};

function SortedLine(props: { sort: Sort }): ReactNode {
  const t = useText("search");
  return h("p", null, t("sortedBy", { order: t(`sort_${props.sort}`) }));
}

it("keeps the drawn search order in the language of the reader over twenty rounds", () => {
  const journey: Sort[] = ["date_desc", "sender"];
  for (let round = 2; round < 20; round += 1) journey.push(PICKS[draw(PICKS.length)]);

  journey.forEach((sort, round) => {
    const where = (step: string) => `seed ${SEED}, round ${round + 1}, ${step}, sort ${sort}`;
    const de = fillOver(EN, DE);
    // An emptied German leaf counts as absent in the fill, so the English name shows under the German frame.
    const hollow = { ...DE, search: { ...(DE.search as Messages), [`sort_${sort}`]: "" } };
    const deHollow = fillOver(EN, hollow);

    const view = render(
      h(TextProvider, { locale: "en", messages: EN, timeZone: "UTC", children: h(SortedLine, { sort }) }),
    );
    expect(view.container.textContent, where("english first")).toBe(SENTENCE[sort].en);

    view.rerender(
      h(TextProvider, { locale: "de", messages: de, timeZone: "UTC", children: h(SortedLine, { sort }) }),
    );
    expect(view.container.textContent, where("german")).toBe(SENTENCE[sort].de);

    view.rerender(
      h(TextProvider, {
        locale: "de",
        messages: deHollow,
        timeZone: "UTC",
        children: h(SortedLine, { sort }),
      }),
    );
    expect(view.container.textContent, where("german over the english name")).toBe(
      SENTENCE[sort].deOverEnglishName,
    );

    view.rerender(
      h(TextProvider, { locale: "de", messages: de, timeZone: "UTC", children: h(SortedLine, { sort }) }),
    );
    expect(view.container.textContent, where("german restored")).toBe(SENTENCE[sort].de);

    view.rerender(
      h(TextProvider, { locale: "en", messages: EN, timeZone: "UTC", children: h(SortedLine, { sort }) }),
    );
    expect(view.container.textContent, where("english back")).toBe(SENTENCE[sort].en);
  });
});
