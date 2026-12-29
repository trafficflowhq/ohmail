/** @vitest-environment jsdom */
/** A ready archive answering the direction on screen lends its total; a filter keeps naming the list. */
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddressModel } from "@ohmail/app-logic/address";
import { TextProvider, useText, type Messages } from "../../src/text/index.js";
import { AddressAbove } from "../../src/address/AddressAbove.js";
import addressDe from "../../messages/address.de.json" with { type: "json" };
import addressEn from "../../messages/address.en.json" with { type: "json" };
import searchDe from "../../messages/search.de.json" with { type: "json" };
import searchEn from "../../messages/search.en.json" with { type: "json" };

/** The blank each render of the meeting handed over, newest last. */
const blanks = vi.hoisted(() => ({ held: [] as Array<{ label: string; hot: boolean } | null> }));
/** What the search translator said for a key asked of it, for the number-grouping comparison. */
const said = vi.hoisted(() => ({ word: "" }));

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

const rows = Array.from({ length: 50 }, (_, i) => ({ id: `row-${i}` }));

/** As the hook hands it: the direction on screen, its counts, and the archive's answer beneath. */
function fixture(query: string, answer: Record<string, unknown>, rowCount: number): AddressModel {
  return {
    side: "from",
    query,
    counts: { all: 50, from: 50, to: 0 },
    list: { rows: rows.slice(0, rowCount) },
    empty: false,
    loading: false,
    archive: {
      archive: { state: "ready", items: rows, ...answer },
      coverage: "complete",
      indexing: false,
    },
  } as unknown as AddressModel;
}

function Ask({ word, count }: { word: string; count: number }): ReactNode {
  said.word = useText("search")(word, { count });
  return null;
}

function mount(lang: "en" | "de", model: AddressModel, ask?: { word: string; count: number }): void {
  render(
    <TextProvider locale={lang} messages={WORDS[lang]} timeZone="UTC">
      {ask ? <Ask word={ask.word} count={ask.count} /> : null}
      <AddressAbove model={model} />
    </TextProvider>,
  );
}
beforeEach(() => {
  blanks.held.length = 0;
});
afterEach(() => cleanup());
describe("the reading column above an address with a settled archive", () => {
  it.each(["en", "de"] as const)("%s: a whole-mailbox total beats the loaded page", (lang) => {
    mount(lang, fixture("", { total: 182, direction: "from", importing: false }, 50));
    expect(blanks.held[blanks.held.length - 1]).toEqual(
      lang === "en"
        ? { label: "182 in your whole mailbox", hot: false }
        : { label: "182 in deinem ganzen Postfach", hot: false },
    );
  });

  it.each(["en", "de"] as const)("%s: a bounded total keeps its lower-bound wording", (lang) => {
    const ask = { word: "addressArchiveAtLeast", count: 10000 };
    mount(lang, fixture("", { total: 10000, direction: "from", importing: false, atLeast: true }, 50), ask);
    expect(blanks.held[blanks.held.length - 1]).toEqual({ label: said.word, hot: false });
    expect(said.word).toMatch(lang === "en" ? /at least/ : /mindestens/);
    expect(said.word).toMatch(lang === "en" ? /10,000/ : /10\.000/);
    const sync = { word: "addressArchiveSyncedAtLeast", count: 10000 };
    mount(lang, fixture("", { total: 10000, direction: "from", importing: true, atLeast: true }, 50), sync);
    expect(blanks.held[blanks.held.length - 1]).toEqual({ label: said.word, hot: false });
    expect(said.word).toMatch(lang === "en" ? /synced so far/ : /synchronisierten Mails/);
  });

  it.each(["en", "de"] as const)("%s: a filter still names what the list holds", (lang) => {
    mount(lang, fixture("invoice", { total: 182, direction: "from", importing: false }, 1));
    expect(blanks.held[blanks.held.length - 1]).toEqual(
      lang === "en" ? { label: "1 message", hot: false } : { label: "1 Nachricht", hot: false },
    );
  });
});
