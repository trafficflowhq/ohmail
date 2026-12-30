/** @vitest-environment jsdom */
/** One row of the list is the tab stop: the open one, else the row that held it, else the first. */
import { cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LetterRows } from "../../src/place-list/LetterRows.js";
import { useListStop } from "../../src/place-list/list-stop.js";
import { letter } from "../reader/support/mail.js";

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
  useLocale: () => "en",
}));
vi.mock("../../src/frame/windows.js", () => ({
  useMessageWindow: () => undefined,
}));

afterEach(cleanup);

function stand(initial: { keys: string[]; open: string | null }) {
  return renderHook(({ keys, open }: { keys: string[]; open: string | null }) => useListStop(keys, open), {
    initialProps: initial,
  });
}

it("the stop is the open row where one stands, the first row where none does, and nothing for an empty list", () => {
  const walk = stand({ keys: ["cedar one", "birch two", "maple three"], open: null });
  expect(walk.result.current).toBe("cedar one");
  walk.rerender({ keys: ["cedar one", "birch two", "maple three"], open: "birch two" });
  expect(walk.result.current).toBe("birch two");
  const empty = stand({ keys: [], open: null });
  expect(empty.result.current).toBeNull();
});

it("a new row on top does not take the stop, and its leaving returns it to the new first row", () => {
  const walk = stand({ keys: ["cedar one", "birch two"], open: null });
  expect(walk.result.current).toBe("cedar one");
  walk.rerender({ keys: ["maple new", "cedar one", "birch two"], open: null });
  expect(walk.result.current).toBe("cedar one");
  walk.rerender({ keys: ["maple new", "birch two"], open: null });
  expect(walk.result.current).toBe("maple new");
});

it("with no letter open the first row carries the one tab stop", () => {
  const { container } = render(
    <LetterRows
      label="Inbox"
      rows={[letter("cedar one"), letter("birch two"), letter("maple three")]}
      cursor={null}
      press={() => {}}
      stamp={(iso: string) => iso}
      spoken={() => "read"}
    />,
  );
  const stops = [...container.querySelectorAll<HTMLElement>(".oh-row-open")].filter(
    (open) => open.tabIndex === 0,
  );
  expect(stops).toHaveLength(1);
  expect(stops[0]).toBe(container.querySelector(".oh-row-open"));
});
