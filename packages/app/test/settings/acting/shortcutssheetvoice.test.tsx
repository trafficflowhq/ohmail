/** @vitest-environment jsdom */
import { KeymapContext, useKeyBindings, useKeymapStore } from "@ohmail/app-logic/keys";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AboutPane, aboutStates } from "../../../src/settings/about/index.js";
import { FrameContext, type FrameInner } from "../../../src/frame/commands.js";
import { SHEET_CHORD } from "../../../src/frame/keyboard/availability.js";
import { drawn, said } from "./words.js";

afterEach(cleanup);

const publisher = { lines: ["The Publisher Ltd", "1 Street, Town"], address: "help@example.org" };
const states = aboutStates(publisher, "The server could not be reached.");

function AboutWithShortcut({ frame }: { frame: FrameInner }) {
  const keys = useKeymapStore();
  return (
    <KeymapContext.Provider value={keys}>
      <FrameContext.Provider value={frame}>
        <KeyboardHelpBinding />
        <AboutPane model={states.synced.model} />
      </FrameContext.Provider>
    </KeymapContext.Provider>
  );
}

function KeyboardHelpBinding() {
  useKeyBindings(
    [{ chord: SHEET_CHORD, group: "app", label: "Keyboard shortcuts", run: () => {} }],
    "global",
  );
  return null;
}

function shown(over: "keys" | null) {
  const calls = vi.fn();
  const frame = {
    api: { commands: { over: calls }, plan: { device: "desktop" }, over },
  } as unknown as FrameInner;
  drawn(<AboutWithShortcut frame={frame} />);
  return { calls, button: screen.getByRole("button", { name: said("en", "settingsAbout", "showKeyboard") }) };
}

describe("the shortcuts button announces what it opens", () => {
  it("with no over standing, says it opens a dialog, not open, and one click reaches the keys sheet", () => {
    const { calls, button } = shown(null);
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(calls.mock.calls).toEqual([["keys"]]);
  });

  it("with the keys sheet open, says it is expanded, and the publisher link stays without a popup claim", () => {
    const { button } = shown("keys");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const link = screen.getByRole("link", { name: publisher.address });
    expect(link.getAttribute("aria-haspopup")).toBeNull();
  });
});
