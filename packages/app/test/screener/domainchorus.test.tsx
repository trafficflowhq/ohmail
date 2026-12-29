/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { rowPlace } from "../../src/screener/list/shelf-facts.js";
import { TextProvider, useText, type Messages } from "../../src/text/index.js";
import en from "../../messages/screener.en.json" with { type: "json" };
import de from "../../messages/screener.de.json" with { type: "json" };

/**
 * THE ROW'S CHOICES NAME THE REACH: on a waiting sender whose decision reaches the whole domain, both the suggested
 * place and the alternative say whose mail the decision is about; on one address the labels stay as they were.
 */

type View = Parameters<typeof rowPlace>[1];
type Model = Parameters<typeof rowPlace>[2];

function words(lang: "en" | "de") {
  const { result } = renderHook(() => ({ t: useText("screener"), screening: useText("screening") }), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <TextProvider locale={lang} messages={(lang === "en" ? en : de) as Messages} timeZone="UTC">
        {children}
      </TextProvider>
    ),
  });
  return result.current;
}

function placeFor(scope: "sender" | "domain", lang: "en" | "de") {
  const { t, screening } = words(lang);
  const sender = {
    id: "s",
    from: { name: "Team", address: "team@example.test" },
    conversation: null,
    held: [],
    ai: { dest: "reads" },
  } as unknown as View["rows"][number];
  const view = {
    segment: "waiting",
    scopeOf: () => scope,
    choose: vi.fn(),
    shown: null,
    openId: null,
  } as unknown as View;
  const model = { waiting: [sender], unsubClaimOf: () => "none" } as unknown as Model;
  return rowPlace(true, view, model, t, screening, vi.fn())(sender);
}

const receipts = (place: NonNullable<ReturnType<ReturnType<typeof rowPlace>>>) =>
  place.choices.find(({ icon }) => icon === "receipts")?.label;

describe("the row's choices name the reach of a waiting decision", () => {
  it("says who the whole domain is about, in both languages", () => {
    const place = placeFor("domain", "en");
    expect(place?.accept?.label).toBe("Everyone at @example.test → News");
    expect(place?.accept?.word).toBe("News");
    expect(receipts(place!)).toBe("Everyone at @example.test → Receipts");
    const german = placeFor("domain", "de");
    expect(german?.accept?.label).toBe("Alle bei @example.test → News");
    expect(receipts(german!)).toBe("Alle bei @example.test → Belege");
  });

  it("keeps the sender-only labels when the reach is one address", () => {
    const place = placeFor("sender", "en");
    expect(place?.accept?.label).toBe("News");
    expect(receipts(place!)).toBe("Move sender to Receipts");
    const german = placeFor("sender", "de");
    expect(german?.accept?.label).toBe("News");
    expect(receipts(german!)).toBe("Absender in den Ordner „Belege“ verschieben");
  });
});
