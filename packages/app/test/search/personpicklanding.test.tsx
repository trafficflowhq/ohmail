/**
 * WHAT THE TEST ASKS: a keyboard pick in the From or To people menu lands the keyboard in the search field after
 * the menu is gone; a pointer pick does not move focus at all.
 */
/** @vitest-environment jsdom */
import { useRef, useState, type ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchPersonRow } from "../../src/search/SearchNarrow.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { session: { today: new Date(2026, 11, 25) } } }),
}));

const eva = { name: "Eva", address: "eva@example.test", count: 1, lastAt: 1 };

function host() {
  function Shell() {
    const [person, setPerson] = useState<null>(null);
    const boxRef = useRef<HTMLInputElement>(null);
    const model = { person, setPerson, boxRef } as unknown as SearchListModel;
    const beside = {
      people: () => [eva],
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

function typedPerson(word: string): HTMLElement {
  return screen.getByRole("button", { name: word });
}

afterEach(cleanup);

it("Enter on a full address in From presses From and lands in the field", () => {
  host();
  fireEvent.click(typedPerson("From"));
  const box = screen.getByRole("textbox", { name: "Name or address" });
  box.focus();
  fireEvent.change(box, { target: { value: eva.address } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(typedPerson("From").getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Ask" }));
});

it("a keyboard click in the To menu lands in the field, a pointer click does not", () => {
  host();
  fireEvent.click(typedPerson("To"));
  fireEvent.click(screen.getByRole("menuitem", { name: /Eva/ }), { detail: 0 });
  expect(typedPerson("To").getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Ask" }));
  cleanup();

  host();
  fireEvent.click(typedPerson("To"));
  fireEvent.click(screen.getByRole("menuitem", { name: /Eva/ }), { detail: 1 });
  expect(typedPerson("To").getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Ask" }));
});
