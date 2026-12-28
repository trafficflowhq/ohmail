/**
 * WHAT THE TEST ASKS: a pasted domain typed with combining marks (u + U+0308) still finds the saved sender, and
 * a literal saved row keeps its own spelling when Enter confirms.
 */
/** @vitest-environment jsdom */
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchPersonRow } from "../../src/search/SearchNarrow.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { session: { today: new Date(2026, 11, 25) } } }),
}));

const bookshop = {
  name: "Bookshop",
  address: "info@xn--bcher-kva.test",
  count: 1,
  lastAt: 1,
};

// u + combining diaeresis instead of the precomposed letter.
const splitU = `info@b${String.fromCharCode(117, 776)}cher.test`;

function host(book: readonly { name: string; address: string; count: number; lastAt: number }[]) {
  const setPerson = vi.fn();
  const model = { person: null, setPerson, boxRef: { current: null } } as unknown as SearchListModel;
  const beside = { people: () => book } as unknown as ComponentProps<typeof SearchPersonRow>["beside"];
  render(
    <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
      <SearchPersonRow model={model} beside={beside} />
    </TextProvider>,
  );
  return { setPerson };
}

afterEach(cleanup);

it("Enter on a pasted split-mark domain keeps the saved sender", () => {
  const { setPerson } = host([bookshop]);
  fireEvent.click(screen.getByRole("button", { name: "From" }));
  const box = screen.getByRole("textbox", { name: "Name or address" });
  fireEvent.change(box, { target: { value: splitU } });
  expect(screen.getAllByRole("menuitem")).toHaveLength(1);
  fireEvent.keyDown(box, { key: "Enter" });
  expect(setPerson).toHaveBeenCalledTimes(1);
  expect(setPerson.mock.calls[0]?.[0]).toMatchObject({
    name: "Bookshop",
    address: bookshop.address,
    dir: "from",
  });
});

it("Enter chooses the literal saved row with its original spelling", () => {
  const { setPerson } = host([bookshop, { name: "Books", address: splitU, count: 1, lastAt: 1 }]);
  fireEvent.click(screen.getByRole("button", { name: "From" }));
  const box = screen.getByRole("textbox", { name: "Name or address" });
  fireEvent.change(box, { target: { value: splitU } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(setPerson).toHaveBeenCalledTimes(1);
  expect(setPerson.mock.calls[0]?.[0]).toMatchObject({
    name: "Books",
    address: splitU,
    dir: "from",
  });
});
