/** @vitest-environment jsdom */
/** A filter that matches nothing inside a truncated archive must say how much was searched, not that letters are shown. */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AddressModel } from "@ohmail/app-logic/address";
import { expect, it, vi } from "vitest";
import { AddressList } from "../../src/address/AddressList.js";
import type { PaneProps } from "../../src/frame/contract.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import addressDe from "../../messages/address.de.json" with { type: "json" };
import addressEn from "../../messages/address.en.json" with { type: "json" };
import searchDe from "../../messages/search.de.json" with { type: "json" };
import searchEn from "../../messages/search.en.json" with { type: "json" };

const store = vi.hoisted(() => ({ query: "", empty: false, rows: [] as object[] }));

vi.mock("@ohmail/app-logic/address", () => ({
  useAddressModel: () => model(store.query, store.empty, store.rows),
}));
vi.mock("../../src/place-list/index.js", () => ({
  ListColumn: ({ children }: { children?: ReactNode }) => children,
  LetterRows: () => null,
}));
vi.mock("@ohmail/ui/mail", async (real) => {
  const kit = await real<typeof import("@ohmail/ui/mail")>();
  return { ...kit, ListLine: (props: Parameters<typeof kit.ListLine>[0]) => props.children };
});

const WORDS: Record<"en" | "de", Messages> = {
  en: { ...addressEn, ...searchEn } as Messages,
  de: { ...addressDe, ...searchDe } as Messages,
};

/** A ready archive with two of seven letters in it and a model shaped as the task describes. */
function model(query: string, empty: boolean, rows: object[]): AddressModel {
  return {
    name: "cedar",
    address: "cedar@example.test",
    side: "all",
    query,
    setQuery: () => undefined,
    choose: () => undefined,
    counts: { all: 2, from: 1, to: 1 },
    list: { rows, cursor: null, verbs: [], press: () => undefined },
    archive: {
      archive: { state: "ready", items: [{}, {}], total: 7, direction: "any", importing: false },
      counts: { any: 7, from: 4, to: 3 },
      coverage: "complete",
      indexing: false,
    },
    loading: false,
    empty,
    placeOf: () => "",
    stamp: () => "",
    back: null,
  } as unknown as AddressModel;
}

/** The words only: the kit wraps parts of a sentence in spans and dots. */
const plain = (html: string): string => html.replace(/<[^>]*>/g, "");

const PLAN = { device: "desktop", columns: 2 } as unknown as PaneProps["plan"];

function draw(lang: "en" | "de"): string {
  return renderToStaticMarkup(
    <TextProvider locale={lang} messages={WORDS[lang]} timeZone="UTC">
      <AddressList plan={PLAN} />
    </TextProvider>,
  );
}

it("says how much was searched when the filter matches nothing", () => {
  store.query = "xyz";
  store.empty = true;
  store.rows = [];
  const html = plain(draw("en"));
  expect(html).toContain("Nothing matched");
  expect(html).toContain("Only the first 2 archive results were searched.");
  expect(html).not.toContain("showing the first 2");
});

it("says it in German too", () => {
  store.query = "xyz";
  store.empty = true;
  store.rows = [];
  const html = plain(draw("de"));
  expect(html).toContain("Nichts gefunden");
  expect(html).toContain("Nur die ersten 2 Archivtreffer wurden durchsucht.");
  expect(html).not.toContain("die ersten 2 werden gezeigt");
});

it("keeps the old showing sentence for a whitespace filter", () => {
  store.query = "   ";
  store.empty = false;
  store.rows = [{}, {}];
  expect(plain(draw("en"))).toContain("showing the first 2");
  expect(plain(draw("de"))).toContain("die ersten 2 werden gezeigt");
});
