/** @vitest-environment jsdom */
/** A settled empty result in one correspondent's mail must be announced as a status, like search does. */
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import type { AddressModel } from "@ohmail/app-logic/address";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddressList } from "../../src/address/AddressList.js";
import type { PaneProps } from "../../src/frame/contract.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import addressEn from "../../messages/address.en.json" with { type: "json" };
import searchEn from "../../messages/search.en.json" with { type: "json" };

const state = vi.hoisted(() => ({
  loading: true,
  empty: false,
  query: "invoice",
  side: "all" as "all" | "from",
}));

vi.mock("@ohmail/app-logic/address", () => ({
  useAddressModel: () => model(),
}));
vi.mock("../../src/place-list/index.js", () => ({
  ListColumn: ({ children }: { children?: ReactNode }) => children,
  LetterRows: () => null,
}));

const WORDS = { en: { ...addressEn, ...searchEn } as Messages };

/** No archive, no rows, and the flags held in the mutable state above. */
function model(): AddressModel {
  return {
    name: "cedar",
    address: "cedar@example.test",
    side: state.side,
    query: state.query,
    setQuery: () => undefined,
    choose: () => undefined,
    counts: { all: 0, from: 0, to: 0 },
    list: { rows: [], cursor: null, verbs: [], press: () => undefined },
    archive: null,
    loading: state.loading,
    empty: state.empty,
    placeOf: () => "",
    stamp: () => "",
    back: null,
  } as unknown as AddressModel;
}

const PLAN = { device: "desktop", columns: 2 } as unknown as PaneProps["plan"];

function frame() {
  return (
    <TextProvider locale="en" messages={WORDS.en} timeZone="UTC">
      <AddressList plan={PLAN} />
    </TextProvider>
  );
}

function statusesWith(words: string): HTMLElement[] {
  return screen.getAllByRole("status").filter((node) => node.textContent?.includes(words));
}

afterEach(cleanup);

describe("quiet correspondent empty", () => {
  it("announces the settled empty search result as one status", () => {
    state.loading = true;
    state.empty = false;
    state.query = "invoice";
    state.side = "all";
    const view = render(frame());
    expect(screen.queryByRole("status")).toBeNull();
    state.loading = false;
    state.empty = true;
    view.rerender(frame());
    expect(statusesWith(searchEn.search.nothingMatched)).toHaveLength(1);
  });

  it("holds the same status node when the query clears and the side switches", () => {
    state.loading = false;
    state.empty = true;
    state.query = "invoice";
    state.side = "all";
    const view = render(frame());
    const before = statusesWith(searchEn.search.nothingMatched);
    expect(before).toHaveLength(1);
    state.query = "";
    state.side = "from";
    view.rerender(frame());
    const after = screen.getAllByRole("status");
    expect(after).toHaveLength(1);
    expect(after[0]).toBe(before[0]);
    expect(after[0].textContent).toContain(addressEn.address.empty.from);
  });
});
