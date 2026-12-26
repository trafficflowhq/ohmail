/** @vitest-environment jsdom */
import { KeymapContext, useKeyBindings, useKeymapStore } from "@ohmail/app-logic/keys";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AboutPane } from "../../../src/settings/about/index.js";
import { FrameContext, type FrameInner } from "../../../src/frame/commands.js";
import { SHEET_CHORD } from "../../../src/frame/keyboard/availability.js";
import { drawn, said } from "./words.js";

afterEach(cleanup);

function KeyboardHelpBinding() {
  useKeyBindings(
    [{ chord: SHEET_CHORD, group: "app", label: "Keyboard shortcuts", run: () => {} }],
    "global",
  );
  return null;
}

function DemoAbout({ frame, bind }: { frame: FrameInner | null; bind: boolean }) {
  const keys = useKeymapStore();
  return (
    <KeymapContext.Provider value={keys}>
      <FrameContext.Provider value={frame}>
        {bind ? <KeyboardHelpBinding /> : null}
        <AboutPane demo />
      </FrameContext.Provider>
    </KeymapContext.Provider>
  );
}

const frameOf = (device: "desktop" | "phone") =>
  ({ api: { commands: { over: vi.fn() } }, plan: { device } }) as unknown as FrameInner;

describe("the demo About pane's keyboard note", () => {
  it.each(["en", "de"])("stays off on a phone frame where the chord is unbound: %s", (lang) => {
    drawn(<DemoAbout frame={frameOf("phone")} bind={false} />, lang);
    expect(document.body.textContent ?? "").toContain(said(lang, "about", "p2"));
    expect(document.body.textContent ?? "").not.toContain(said(lang, "about", "keys"));
    cleanup();
  });

  it("says the keys sentence once where the frame has the chord bound", () => {
    drawn(<DemoAbout frame={frameOf("desktop")} bind />);
    const sentence = said("en", "about", "keys");
    expect((document.body.textContent ?? "").split(sentence).length - 1).toBe(1);
    cleanup();
  });
});
