/**
 * WHAT THE TEST ASKS: a saved sender under the encoded domain keeps its stored address when Enter names the
 * readable domain — no duplicate typed choice, and a literal row still wins its own exact address.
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

function host(book: readonly { name: string; address: string; count: number; lastAt: number }[]) {
  const setPerson = vi.fn();
  const model = {
    person: null,
    setPerson,
    boxRef: { current: null },
  } as unknown as SearchListModel;
  const beside = { people: () => book } as unknown as ComponentProps<typeof SearchPersonRow>["beside"];
  render(
    <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
      <SearchPersonRow model={model} beside={beside} />
    </TextProvider>,
  );
  return { setPerson };
}

afterEach(cleanup);

it.each(["info@bücher.test", "Info@Bücher.TEST"])("Enter on %s keeps the stored encoded address", (typed) => {
  const { setPerson } = host([bookshop]);
  fireEvent.click(screen.getByRole("button", { name: "From" }));
  const box = screen.getByRole("textbox", { name: "Name or address" });
  fireEvent.change(box, { target: { value: typed } });
  expect(screen.getAllByRole("menuitem")).toHaveLength(1);
  fireEvent.keyDown(box, { key: "Enter" });
  expect(setPerson).toHaveBeenCalledTimes(1);
  expect(setPerson.mock.calls[0]?.[0]).toMatchObject({
    name: "Bookshop",
    address: bookshop.address,
    dir: "from",
  });
});

it("a literal row at the typed address wins its own exact address", () => {
  const { setPerson } = host([
    { ...bookshop, count: 3 },
    { name: "Books", address: "info@bücher.test", count: 1, lastAt: 1 },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "From" }));
  const box = screen.getByRole("textbox", { name: "Name or address" });
  fireEvent.change(box, { target: { value: "info@bücher.test" } });
  expect(screen.getAllByRole("menuitem")).toHaveLength(2);
  fireEvent.keyDown(box, { key: "Enter" });
  expect(setPerson).toHaveBeenCalledTimes(1);
  expect(setPerson.mock.calls[0]?.[0]).toMatchObject({
    name: "Books",
    address: "info@bücher.test",
    dir: "from",
  });
});
