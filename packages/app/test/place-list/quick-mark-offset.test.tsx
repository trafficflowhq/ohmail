/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createQuickStore, forgetQuick, QuickScope } from "@ohmail/app-logic/lists/quick-find";
import { TextProvider } from "../../src/text/index.js";
import shared from "../../messages/shared.en.json" with { type: "json" };
import { QuickFind } from "../../src/place-list/QuickFind.js";
import { wideWindow } from "../ohbox/setup.js";

/** The ranges of the last highlight built for the marks. */
const held: Range[][] = [];

class Captured {
  constructor(...ranges: Range[]) {
    held.push(ranges);
  }
}

const g = globalThis as { CSS?: unknown; Highlight?: unknown };
const wasCSS = g.CSS;
const wasHighlight = g.Highlight;

beforeEach(() => {
  wideWindow();
  held.length = 0;
  g.CSS = { highlights: new Map<string, unknown>() };
  g.Highlight = Captured;
});
afterEach(() => {
  cleanup();
  forgetQuick();
  g.CSS = wasCSS;
  g.Highlight = wasHighlight;
});

describe("marking a typed term where the name begins with a dotted capital I", () => {
  it("marks pek in three rows whose names differ only in the first letters", () => {
    const store = createQuickStore();
    store.setQuickWords("ohbox", "pek");
    render(
      <TextProvider locale="en" timeZone="UTC" messages={shared}>
        <QuickScope.Provider value={store}>
          <div>
            <QuickFind place="ohbox" phone matched={3} elsewhere={0} />
            <div data-quick-rows>
              <div data-quick-row>İpek</div>
              <div data-quick-row>İİpek</div>
              <div data-quick-row>Ipek</div>
            </div>
          </div>
        </QuickScope.Provider>
      </TextProvider>,
    );
    const ranges = held.at(-1);
    expect(ranges).toBeDefined();
    expect(ranges!.map((range) => range.toString())).toEqual(["pek", "pek", "pek"]);
    expect(ranges!.map((range) => [range.startOffset, range.endOffset])).toEqual([
      [1, 4],
      [2, 5],
      [1, 4],
    ]);
  });
});
