/** @vitest-environment jsdom */
/**
 * The meeting above an address's columns stays blank while the archive is still searching or the
 * device index is still filling: a count over a partial answer is not the count.
 */
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddressModel } from "@ohmail/app-logic/address";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { AddressAbove } from "../../src/address/AddressAbove.js";
import addressEn from "../../messages/address.en.json" with { type: "json" };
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

const WORDS: Record<"en", Messages> = { en: { ...addressEn, ...searchEn } as Messages };

/** A model with one local row: the archive half decides whether its count can be stated. */
function fixture(indexing: boolean, archive?: AddressModel["archive"]): AddressModel {
  return {
    side: "from",
    query: "",
    counts: { all: 1, from: 1, to: 0 },
    list: { rows: [{ id: "the-one" }] },
    empty: false,
    loading: false,
    archive: archive === undefined ? undefined : { indexing, archive },
  } as unknown as AddressModel;
}

function mount(model: AddressModel): void {
  render(
    <TextProvider locale="en" messages={WORDS.en} timeZone="UTC">
      <AddressAbove model={model} />
    </TextProvider>,
  );
}

const searching = { indexing: false, archive: { state: "searching" } as const };
const ready = {
  indexing: false,
  archive: {
    state: "ready" as const,
    items: [],
    total: 0,
    direction: "from" as const,
    importing: false,
  },
};

beforeEach(() => {
  blanks.held.length = 0;
});
afterEach(() => cleanup());

describe("the meeting above an address's columns while the archive settles", () => {
  it("holds the count while the archive searches", () => {
    mount(fixture(searching.indexing, searching.archive));
    expect(blanks.held[blanks.held.length - 1]).toBeNull();
  });

  it("holds the count while the device index fills, even with the archive ready", () => {
    mount(fixture(true, ready.archive));
    expect(blanks.held[blanks.held.length - 1]).toBeNull();
  });

  it("states the count once indexing is complete and the archive answered", () => {
    mount(fixture(ready.indexing, ready.archive));
    expect(blanks.held[blanks.held.length - 1]).toEqual({ label: "1 message", hot: false });
  });
});
