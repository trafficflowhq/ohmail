/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Dock, type DockPlace } from "../../src/mail/Shell/Dock.js";

afterEach(() => {
  cleanup();
});

describe("Dock keeps the keyboard when the count changes source", () => {
  /* The entry is found by its data, like the sister test: a hidden button has no accessible name. */
  const entry = () => {
    const el = document.querySelector<HTMLElement>('[data-place="news"]');
    if (!el) throw new Error("The dock has no news place");
    return el;
  };
  const withCount = (): { readonly count: string; readonly hot: boolean } => ({
    count: "2",
    hot: false,
  });
  const hookPlaces: DockPlace[] = [{ id: "news", label: "News", icon: "news", useCount: withCount }];
  const plainPlaces: DockPlace[] = [{ id: "news", label: "News", icon: "news", count: "3" }];

  it("hands the keyboard to the new button when the count switches source", () => {
    const view = render(<Dock label="Places" floor={1} places={hookPlaces} />);
    entry().focus();
    view.rerender(<Dock label="Places" floor={1} places={plainPlaces} />);
    expect(screen.getByRole("button", { name: "News, 3" })).toBe(document.activeElement);
    view.rerender(<Dock label="Places" floor={1} places={hookPlaces} />);
    expect(screen.getByRole("button", { name: "News, 2" })).toBe(document.activeElement);
  });

  it("leaves the keyboard on a sibling outside the dock", () => {
    const view = render(
      <>
        <button type="button">Elsewhere</button>
        <Dock label="Places" floor={1} places={hookPlaces} />
      </>,
    );
    screen.getByRole("button", { name: "Elsewhere" }).focus();
    view.rerender(
      <>
        <button type="button">Elsewhere</button>
        <Dock label="Places" floor={1} places={plainPlaces} />
      </>,
    );
    expect(screen.getByRole("button", { name: "Elsewhere" })).toBe(document.activeElement);
  });
});
