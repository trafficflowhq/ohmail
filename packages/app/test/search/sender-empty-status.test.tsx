/**
 * WHAT THE TEST ASKS: when the From search ends without a match, the note is said inside a status region, and the
 * words are kept from a screen reader only until the region has stood for a frame.
 */
/** @vitest-environment jsdom */
import { useRef, useState, type ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchPersonRow } from "../../src/search/SearchNarrow.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { session: { today: new Date(2026, 11, 25) } } }),
}));

let resolveArchive: (rows: readonly { address: string; name: string }[]) => void = () => {};

function host() {
  function Shell() {
    const [person, setPerson] = useState<null>(null);
    const boxRef = useRef<HTMLInputElement>(null);
    const model = { person, setPerson, boxRef } as unknown as SearchListModel;
    const none = () => [];
    const archive = () =>
      new Promise<readonly { address: string; name: string }[] | null>((res) => {
        resolveArchive = res;
      });
    const beside = {
      people: none,
      senders: { local: none, archive },
    } as unknown as ComponentProps<typeof SearchPersonRow>["beside"];
    return (
      <>
        <input ref={boxRef} aria-label="Ask" />
        <SearchPersonRow model={model} beside={beside} />
      </>
    );
  }
  return render(
    <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
      <Shell />
    </TextProvider>,
  );
}

function openFrom(): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name: "From" }));
  return screen.getByRole("dialog");
}

afterEach(cleanup);

it("the empty note is one status: loading first, then the verdict, with the box still there", async () => {
  host();
  const dialog = openFrom();
  let spoken = within(dialog).getAllByRole("status");
  expect(spoken).toHaveLength(1);
  expect(spoken[0].textContent).toBe(searchEn.search.findingSenders);
  expect(spoken[0].closest('[role="menu"]')).toBeNull();
  await waitFor(() => {
    expect(spoken[0].querySelector('[aria-hidden="true"]')).toBeNull();
  });
  await act(async () => {
    resolveArchive([]);
  });
  await waitFor(() => {
    expect(spoken[0].textContent).toBe(searchEn.search.nobody);
  });
  expect(within(dialog).getAllByRole("status")).toEqual([spoken[0]]);
  expect(spoken[0].querySelector('[aria-hidden="true"]')).toBeNull();
  expect(screen.getByRole("textbox", { name: "Name or address" })).toBeDefined();
});

it("a typed full address shows its menuitem and no status", () => {
  host();
  const dialog = openFrom();
  fireEvent.change(screen.getByRole("textbox", { name: "Name or address" }), {
    target: { value: "someone@example.test" },
  });
  expect(within(dialog).getByRole("menuitem", { name: "someone@example.test" })).toBeDefined();
  expect(within(dialog).queryByRole("status")).toBeNull();
});
