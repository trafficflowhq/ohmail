/** @vitest-environment jsdom */
/**
 * THE MEETING ABOVE AN ADDRESS'S COLUMNS ANSWERS THE QUESTION THE LIST ANSWERS: a filter that
 * matched nothing is said in the search's words, not in the direction's.
 */
import { act, cleanup, render } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { useAddressList, type AddressModel, type AddressView } from "@ohmail/app-logic/address";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { AddressAbove } from "../../src/address/AddressAbove.js";
import addressDe from "../../messages/address.de.json" with { type: "json" };
import addressEn from "../../messages/address.en.json" with { type: "json" };
import searchDe from "../../messages/search.de.json" with { type: "json" };
import searchEn from "../../messages/search.en.json" with { type: "json" };
import { at, msg, NO_HIT, stamp, walkAt } from "./lists-world.js";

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

const WHO = "corva@ex.example";

const letters: readonly EngineMessage[] = [
  msg({ id: "letter-one", from: "Sender", fromAddress: WHO, date: at(3), subject: "first words" }),
  msg({ id: "letter-two", from: "Sender", fromAddress: WHO, date: at(2), subject: "second words" }),
  msg({ id: "letter-three", from: "Sender", fromAddress: WHO, date: at(1), subject: "third words" }),
];

const WORDS: Record<"en" | "de", Messages> = {
  en: { ...addressEn, ...searchEn } as Messages,
  de: { ...addressDe, ...searchDe } as Messages,
};

function Seat({
  held,
  messages,
  settled = true,
  archive,
}: {
  held: { current: AddressModel | null };
  messages: readonly EngineMessage[];
  settled?: boolean;
  archive?: AddressView & { readonly rows: readonly EngineMessage[] };
}) {
  const [openId, open] = useState<string | null>(null);
  const model = useAddressList({
    openId,
    open,
    markSeen: () => true,
    act: () => {},
    entered: NO_HIT,
    ...walkAt(),
    stamp,
    address: WHO,
    messages,
    settled,
    owed: false,
    side: "from",
    placeOf: () => "Ohbox",
    back: null,
    ...(archive ? { archive } : {}),
  });
  held.current = model;
  return <AddressAbove model={model} />;
}

function mount(lang: "en" | "de", props: Parameters<typeof Seat>[0]): { current: AddressModel | null } {
  const held = { current: null };
  render(
    <TextProvider locale={lang} messages={WORDS[lang]} timeZone="UTC">
      <Seat {...props} held={held} />
    </TextProvider>,
  );
  return held;
}

const FAILED: AddressView & { readonly rows: readonly EngineMessage[] } = {
  items: [],
  counts: { any: 0, from: 0, to: 0 },
  archive: { state: "failed", error: "no answer", errorClass: "", retry: () => {} },
  coverage: "complete",
  indexing: false,
  rows: [],
};

beforeEach(() => {
  blanks.held.length = 0;
});
afterEach(() => cleanup());

describe("the meeting above an address's columns", () => {
  it.each(["en", "de"] as const)(
    "%s: a filter that matched nothing is said in the search's words",
    (lang) => {
      const held = mount(lang, { messages: letters });
      expect(held.current?.counts.from).toBe(3);
      act(() => held.current?.setQuery("zzz"));
      expect(blanks.held[blanks.held.length - 1]).toEqual(
        lang === "en" ? { label: "Nothing matched", hot: false } : { label: "Nichts gefunden", hot: false },
      );
    },
  );

  it.each(["en", "de"] as const)("%s: a whitespace filter keeps the direction's own words", (lang) => {
    const held = mount(lang, { messages: [] });
    act(() => held.current?.setQuery("   "));
    expect(blanks.held[blanks.held.length - 1]).toEqual(
      lang === "en" ? { label: "Nothing from them", hot: false } : { label: "Nichts von ihnen", hot: false },
    );
  });

  it("loading hands no blank, and neither does an archive that failed", () => {
    mount("en", { messages: [], settled: false });
    expect(blanks.held[blanks.held.length - 1]).toBeNull();
    mount("en", { messages: [], archive: FAILED });
    expect(blanks.held[blanks.held.length - 1]).toBeNull();
  });

  it.each(["en", "de"] as const)("%s: a list that holds letters counts them", (lang) => {
    mount(lang, { messages: letters });
    expect(blanks.held[blanks.held.length - 1]).toEqual(
      lang === "en" ? { label: "3 messages", hot: false } : { label: "3 Nachrichten", hot: false },
    );
  });
});
