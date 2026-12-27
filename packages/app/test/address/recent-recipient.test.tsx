/** @vitest-environment jsdom */
/** With only senders listed, an empty "to" column must say the search covered recent mail, not that nothing was sent. */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AddressModel } from "@ohmail/app-logic/address";
import { expect, it, vi } from "vitest";
import { AddressAbove } from "../../src/address/AddressAbove.js";
import { AddressList } from "../../src/address/AddressList.js";
import type { PaneProps } from "../../src/frame/contract.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import addressDe from "../../messages/address.de.json" with { type: "json" };
import addressEn from "../../messages/address.en.json" with { type: "json" };
import searchDe from "../../messages/search.de.json" with { type: "json" };
import searchEn from "../../messages/search.en.json" with { type: "json" };

const store = vi.hoisted(() => ({ coverage: "senders-only" as "senders-only" | "complete" }));
vi.mock("@ohmail/app-logic/address", async (real) => ({
  ...(await real<typeof import("@ohmail/app-logic/address")>()),
  useAddressModel: () => model(),
}));
vi.mock("../../src/place-list/index.js", () => ({
  ListColumn: ({ children }: { children?: ReactNode }) => children,
  LetterRows: () => null,
  PlaceMeeting: ({ blank, children }: { blank: { label: string } | null; children?: ReactNode }) => (
    <>
      <aside>{blank ? blank.label : ""}</aside>
      {children}
    </>
  ),
}));
vi.mock("@ohmail/ui/mail", async (real) => {
  const kit = await real<typeof import("@ohmail/ui/mail")>();
  return { ...kit, ListLine: (props: Parameters<typeof kit.ListLine>[0]) => props.children };
});

const WORDS: Record<"en" | "de", Messages> = {
  en: { ...addressEn, ...searchEn } as Messages,
  de: { ...addressDe, ...searchDe } as Messages,
};
/** A ready archive that answers senders only, and nothing in any column. */
function model(): AddressModel {
  return {
    name: "Alex",
    address: "Alex@example.test",
    side: "to",
    query: "",
    setQuery: () => undefined,
    choose: () => undefined,
    counts: { all: 0, from: 0, to: 0 },
    list: { rows: [], cursor: null, verbs: [], press: () => undefined, visit: () => undefined },
    archive: {
      archive: { state: "ready", items: [], total: 0, direction: "from", importing: false },
      counts: { any: 0, from: 0, to: 0 },
      coverage: store.coverage,
      indexing: false,
    },
    loading: false,
    empty: true,
    placeOf: () => "",
    stamp: () => "",
    back: null,
  } as unknown as AddressModel;
}

const PLAN = { device: "desktop", columns: 2 } as unknown as PaneProps["plan"];
function draw(lang: "en" | "de"): string {
  return renderToStaticMarkup(
    <TextProvider locale={lang} messages={WORDS[lang]} timeZone="UTC">
      <AddressAbove model={model()}>
        <AddressList plan={PLAN} />
      </AddressAbove>
    </TextProvider>,
  );
}

const count = (html: string, phrase: string) => html.split(phrase).length - 1;
/** The kit wraps parts of a sentence in spans and dots; judge on the words only. */
const plain = (html: string): string => html.replace(/<[^>]*>/g, "");
it("says the recent mail was searched, in both columns, when only senders are listed", () => {
  store.coverage = "senders-only";
  const en = plain(draw("en"));
  expect(count(en, "Nothing in recent mail matches")).toBe(2);
  expect(en).not.toContain("Nothing sent to Alex");
  expect(count(en, "Older mail sent to it cannot be listed yet.")).toBe(1);
  const de = plain(draw("de"));
  expect(count(de, "In den neueren Mails passt nichts")).toBe(2);
  expect(de).not.toContain("Nichts an Alex");
  expect(count(de, "Ältere Mails an diese Adresse lassen sich noch nicht auflisten.")).toBe(1);
});

it("keeps the address sentence and the reading-column sentence when coverage is complete", () => {
  store.coverage = "complete";
  const en = plain(draw("en"));
  expect(en).toContain("Nothing sent to Alex@example.test");
  expect(en).toContain("Nothing to them");
  const de = plain(draw("de"));
  expect(de).toContain("Nichts an Alex@example.test geschickt");
  expect(de).toContain("Nichts an sie");
});
