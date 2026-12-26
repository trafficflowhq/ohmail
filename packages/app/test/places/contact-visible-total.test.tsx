/** @vitest-environment jsdom */
/**
 * The meeting above an address's columns names how many letters the filter matched,
 * not the direction's whole total, when a filter is set.
 */
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddressModel } from "@ohmail/app-logic/address";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { AddressAbove } from "../../src/address/AddressAbove.js";
import addressDe from "../../messages/address.de.json" with { type: "json" };
import addressEn from "../../messages/address.en.json" with { type: "json" };
import searchDe from "../../messages/search.de.json" with { type: "json" };
import searchEn from "../../messages/search.en.json" with { type: "json" };

/** The blank each render of the meeting handed over, newest last. */
const blanks = vi.hoisted(() => ({ held: [] as Array<{ label: string; hot: boolean } | null> }));

vi.mock("../../src/place-list/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/place-list/index.js")>();
  return {
    ...actual,
    PlaceMeeting: (props: { blank: { label: string; hot: boolean } | null }): ReactNode => {
      blanks.held.push(props.blank);
      return null;
    },
  };
});

const WORDS: Record<"en" | "de", Messages> = {
  en: { ...addressEn, ...searchEn } as Messages,
  de: { ...addressDe, ...searchDe } as Messages,
};

/** A model as a filter leaves it: three letters in the direction, one matching the query. */
function fixture(query: string): AddressModel {
  return {
    side: "from",
    query,
    counts: { all: 3, from: 3, to: 0 },
    list: { rows: [{ id: "the-match" }] },
    empty: false,
    loading: false,
  } as unknown as AddressModel;
}

function mount(lang: "en" | "de", query: string): void {
  render(
    <TextProvider locale={lang} messages={WORDS[lang]} timeZone="UTC">
      <AddressAbove model={fixture(query)} />
    </TextProvider>,
  );
}

beforeEach(() => {
  blanks.held.length = 0;
});
afterEach(() => cleanup());

describe("the meeting above a filtered address's columns", () => {
  it.each(["en", "de"] as const)("%s: a matching filter names the matches", (lang) => {
    mount(lang, "cor");
    expect(blanks.held[blanks.held.length - 1]).toEqual(
      lang === "en" ? { label: "1 message", hot: false } : { label: "1 Nachricht", hot: false },
    );
  });

  it.each(["en", "de"] as const)("%s: a whitespace filter keeps the direction total", (lang) => {
    mount(lang, "   ");
    expect(blanks.held[blanks.held.length - 1]).toEqual(
      lang === "en" ? { label: "3 messages", hot: false } : { label: "3 Nachrichten", hot: false },
    );
  });
});
