/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createQuickStore, forgetQuick, QuickScope } from "@ohmail/app-logic/lists/quick-find";
import { TextProvider } from "../../src/text/index.js";
import shared from "../../messages/shared.en.json" with { type: "json" };
import { QuickFind } from "../../src/place-list/QuickFind.js";
import { wideWindow } from "../ohbox/setup.js";

beforeEach(wideWindow);
afterEach(() => {
  cleanup();
  forgetQuick();
});

/** The field beside a row of its own list, as a list column places them. */
function view() {
  return render(
    <TextProvider locale="en" timeZone="UTC" messages={shared}>
      <QuickScope.Provider value={createQuickStore()}>
        <div>
          <QuickFind place="ohbox" phone={false} matched={1} elsewhere={0} />
          <div data-quick-rows="">
            <button type="button" className="oh-row-open" />
          </div>
        </div>
      </QuickScope.Provider>
    </TextProvider>,
  );
}
const box = () => screen.getByRole("textbox", { name: "Search the Ohbox" }) as HTMLInputElement;
const rowButton = () => document.querySelector(".oh-row-open")!;

describe("after one long escape, the list's filter stays ready to type in", () => {
  it("clears on the first escape with the field still focused, and a held repeat changes nothing", () => {
    view();
    const input = box();
    input.focus();
    let dispatched = 0;
    input.addEventListener("change", () => {
      dispatched += 1;
    });
    fireEvent.change(input, { target: { value: "rent" } });
    expect(input.value).toBe("rent");
    expect(dispatched).toBe(1);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Escape", repeat: true });
    /* The repeat is not a new act: no clearing is dispatched, and the keys stay in the field. */
    expect(dispatched).toBe(1);
    expect(document.activeElement).toBe(input);
  });

  it("a second fresh escape on the empty field gives the keys to the row", () => {
    view();
    const input = box();
    input.focus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.activeElement).toBe(rowButton());
  });
});
