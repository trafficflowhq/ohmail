/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Seg } from "../../src/base/Primitives/Seg.js";

afterEach(cleanup);

const choices = [
  { value: "en", label: "EN" },
  { value: "de", label: "DE" },
] as const;

function draw(disabled: boolean) {
  return (
    <>
      <Seg label="Language" value="en" options={choices} fit="tight" quiet disabled={disabled} />
      <input aria-label="Side note" />
    </>
  );
}

describe("a choice stays reachable when the group is turned off while saving", () => {
  it("gives the group the place while disabled, then returns it to the chosen choice", () => {
    const view = render(draw(false));
    const de = screen.getByRole("button", { name: "DE" }) as HTMLButtonElement;
    de.focus();
    expect(document.activeElement).toBe(de);

    view.rerender(draw(true));
    const en = screen.getByRole("button", { name: "EN" }) as HTMLButtonElement;
    expect(en.disabled).toBe(true);
    expect(de.disabled).toBe(true);
    // jsdom can leave the disabled button as the active element.
    expect(en === document.activeElement || de === document.activeElement).toBe(false);
    const group = screen.getByRole("group", { name: "Language" });
    expect(document.activeElement).toBe(group);

    view.rerender(draw(false));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "DE" }));
  });

  it("leaves focus where the reader moved during the wait", () => {
    const view = render(draw(false));
    screen.getByRole("button", { name: "DE" }).focus();
    view.rerender(draw(true));
    const input = screen.getByRole("textbox", { name: "Side note" });
    input.focus();
    view.rerender(draw(false));
    expect(document.activeElement).toBe(input);
  });
});
