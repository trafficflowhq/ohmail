/** @vitest-environment jsdom */
/** When the archive search falls back to recent mail, the fallback words must be announced as a status. */
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import type { AddressModel } from "@ohmail/app-logic/address";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddressList } from "../../src/address/AddressList.js";
import type { PaneProps } from "../../src/frame/contract.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import addressEn from "../../messages/address.en.json" with { type: "json" };
import searchEn from "../../messages/search.en.json" with { type: "json" };

const store = vi.hoisted(() => ({ errorClass: "timeout", retry: vi.fn() }));

vi.mock("@ohmail/app-logic/address", () => ({
  useAddressModel: () => model(store.errorClass, store.retry),
}));
vi.mock("../../src/place-list/index.js", () => ({
  ListColumn: ({ children }: { children?: ReactNode }) => children,
  LetterRows: () => null,
}));

const WORDS = { en: { ...addressEn, ...searchEn } as Messages };

/** A failed archive and a model shaped as the task describes. */
function model(errorClass: string, retry: () => void): AddressModel {
  return {
    name: "cedar",
    address: "cedar@example.test",
    side: "all",
    query: "",
    setQuery: () => undefined,
    choose: () => undefined,
    counts: { all: 0, from: 0, to: 0 },
    list: { rows: [], cursor: null, verbs: [], press: () => undefined },
    archive: {
      archive: { state: "failed", error: "", errorClass, retry },
      counts: { any: 0, from: 0, to: 0 },
      coverage: "complete",
      indexing: false,
    },
    loading: false,
    empty: false,
    placeOf: () => "",
    stamp: () => "",
    back: null,
  } as unknown as AddressModel;
}

const PLAN = { device: "desktop", columns: 2 } as unknown as PaneProps["plan"];

function draw() {
  return render(
    <TextProvider locale="en" messages={WORDS.en} timeZone="UTC">
      <AddressList plan={PLAN} />
    </TextProvider>,
  );
}

afterEach(cleanup);

describe("archive failure words", () => {
  it("says the timeout fallback as a status and offers a retry that runs once", () => {
    store.errorClass = "timeout";
    store.retry.mockClear();
    draw();
    const statuses = screen
      .getAllByRole("status")
      .filter((node) => node.textContent?.includes(addressEn.address.archive.unanswered));
    expect(statuses).toHaveLength(1);
    const retry = screen.getByRole("button", { name: addressEn.address.archive.retry });
    retry.click();
    expect(store.retry).toHaveBeenCalledTimes(1);
  });

  it("says the offline fallback as a status without a retry", () => {
    store.errorClass = "read_only offline_read_only";
    draw();
    const statuses = screen
      .getAllByRole("status")
      .filter((node) => node.textContent?.includes("ohmail Cloud cannot be reached"));
    expect(statuses).toHaveLength(1);
    expect(statuses[0].textContent).toContain("this computer");
    expect(screen.queryByRole("button", { name: addressEn.address.archive.retry })).toBeNull();
  });
});
