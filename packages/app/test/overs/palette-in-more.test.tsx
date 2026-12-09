/** @vitest-environment jsdom */
/**
 * THE PALETTE'S KEY UNDER THE PHONE'S MORE. The dock's More stands the whole rail over the app as a drawer.
 * Its palette button works by touch, and `Ctrl+K` works after the drawer closes; pressed while the drawer
 * stands, its key must open the palette just the same — a key the drawer does not take is the app's.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Frame } from "../../src/frame/Frame.js";
import { paletteOver } from "../../src/palette/index.js";
import { keySheetOver } from "../../src/keys/sheet/index.js";
import { TextProvider } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };
import { fakeHost, NO_ENGINE } from "../support/fake-host.js";
import { fakeWindow } from "../support/fake-window.js";
import { FRAME_WORDS } from "../support/frame-words.js";

function mountPhone(onKeyDown?: () => void) {
  const made = fakeHost({
    engine: NO_ENGINE,
    service: "self",
    scope: "acct-1",
    window: fakeWindow("phone"),
    places: {
      ohbox: { id: "ohbox", body: "ohbox", rail: null, panes: { kind: "wide", Wide: () => <>ohbox</> } },
    },
    overs: { palette: paletteOver, keys: keySheetOver },
  });
  render(
    <div onKeyDown={onKeyDown}>
      <TextProvider
        locale="en"
        messages={{ ...FRAME_WORDS.en, palette: searchEn.palette, shortcuts: searchEn.shortcuts }}
        timeZone="Europe/Zurich"
      >
        <Frame host={made.host} />
      </TextProvider>
    </div>,
  );
  return made;
}

/** The palette's key, pressed where the keys are. */
const paletteKey = () =>
  act(() => fireEvent.keyDown(document.activeElement ?? document.body, { key: "k", ctrlKey: true }));

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("the palette's key inside the More drawer", () => {
  it("opens the palette while the drawer stands, with the drawer still open", () => {
    mountPhone();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    const drawer = screen.getByRole("dialog", { name: "More" });
    expect(screen.queryByRole("listbox")).toBeNull();
    paletteKey();
    expect(screen.getByRole("listbox"), "Ctrl+K inside More opens the palette").not.toBeNull();
    expect(drawer.isConnected, "More stays open under the palette").toBe(true);
  });

  it("keeps drawer keys from reaching the underlying page", () => {
    const parent = vi.fn();
    const outside = vi.fn();
    window.addEventListener("keydown", outside);
    try {
      mountPhone(parent);
      fireEvent.click(screen.getByRole("button", { name: "More" }));
      const drawer = screen.getByRole("dialog", { name: "More" });
      const button = drawer.querySelector("button")!;
      fireEvent.keyDown(button, { key: "ArrowDown" });
      fireEvent.keyDown(button, { key: "j" });
      expect(parent).not.toHaveBeenCalled();
      expect(outside).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", outside);
    }
  });

  it("keeps opening it after the drawer is closed with Escape, as before", () => {
    mountPhone();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    act(() => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    expect(screen.queryByRole("dialog", { name: "More" })).toBeNull();
    paletteKey();
    expect(screen.getByRole("listbox"), "Ctrl+K after closing More still opens the palette").not.toBeNull();
  });
});
