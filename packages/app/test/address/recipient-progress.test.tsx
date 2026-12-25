/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AddressModel, AddressSide } from "@ohmail/app-logic/address";
import { expect, it, vi } from "vitest";
import { AddressList } from "../../src/address/AddressList.js";
import type { PaneProps } from "../../src/frame/contract.js";

const store = vi.hoisted(() => ({ indexing: false, side: "to" as AddressSide }));

vi.mock("@ohmail/app-logic/address", () => ({
  useAddressModel: () => model(store.indexing, store.side),
}));
vi.mock("../../src/place-list/index.js", () => ({
  ListColumn: ({ children }: { children?: ReactNode }) => children,
  LetterRows: () => null,
}));
vi.mock("@ohmail/ui/mail", async (real) => {
  const kit = await real<typeof import("@ohmail/ui/mail")>();
  return { ...kit, ListLine: (props: Parameters<typeof kit.ListLine>[0]) => props.children };
});
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));

function model(indexing: boolean, side: AddressSide): AddressModel {
  return {
    name: "A",
    address: "A",
    side,
    query: "",
    setQuery: () => undefined,
    choose: () => undefined,
    counts: { all: 0, from: 0, to: 0 },
    list: { rows: [], cursor: null, verbs: [], press: () => undefined } as unknown as AddressModel["list"],
    archive: {
      archive: { state: "ready", items: [], total: 0, direction: "any", importing: false },
      counts: { all: 0, from: 0, to: 0 },
      coverage: "senders-only",
      indexing,
    },
    loading: false,
    empty: false,
    placeOf: () => "",
    stamp: () => "",
    back: null,
  };
}

const PLAN = { device: "desktop", columns: 2 } as unknown as PaneProps["plan"];

function draw(indexing: boolean, side: AddressSide): string {
  store.indexing = indexing;
  store.side = side;
  return renderToStaticMarkup(<AddressList plan={PLAN} />);
}

it("shows the indexing notice above the recipients reason while the read runs", () => {
  const html = draw(true, "to");
  expect(html).toContain("archive.indexing");
  expect(html.indexOf("archive.indexing")).toBeLessThan(html.indexOf("archive.noRecipientsWhy"));
  expect(html).not.toContain("archive.bySenderWhy");
});

it("keeps only the recipients reason when the read is done", () => {
  const html = draw(false, "to");
  expect(html).not.toContain("archive.indexing");
  expect(html).toContain("archive.noRecipientsWhy");
});
