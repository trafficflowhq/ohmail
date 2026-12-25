/** @vitest-environment jsdom */
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { markEntry, pageMarks } from "../../src/host/browser/page-marks.js";

/** Two windows visit different places while the browser makes bare entries; each window's page words must survive. */

const kinds = ["bare", "refresh", "app"] as const;
type Kind = (typeof kinds)[number];

/** One step of the fixed sequence the turns draw from. */
function draw(state: number): number {
  return (Math.imul(state, 1664525) + 1013904223) >>> 0;
}

function treeName(page: Window, first: Window): string {
  return page === first ? "first" : "second";
}

it("each window keeps its own page words through bare, refresh and app-only visits", () => {
  for (const seed of [85, 86]) {
    let s = seed;
    const domFirst = new JSDOM("", { url: "https://mail.test/#/ohbox" });
    const domSecond = new JSDOM("", { url: "https://mail.test/#/ohbox" });
    const first = domFirst.window as unknown as Window;
    const second = domSecond.window as unknown as Window;
    try {
      first.history.replaceState({ __NA: true, tree: ["first", 0] }, "");
      second.history.replaceState({ __NA: true, tree: ["second", 0] }, "");
      // The app reads the page's marks once when the window loads, as it does before any visit writes.
      pageMarks(first);
      pageMarks(second);
      const want = new Map<Window, object>([
        [first, { __NA: true, tree: ["first", 0] }],
        [second, { __NA: true, tree: ["second", 0] }],
      ]);
      for (let turn = 0; turn < 20; turn++) {
        s = draw(s);
        const page = (s >>> 16) % 2 === 0 ? first : second;
        s = draw(s);
        const kind: Kind = kinds[s % kinds.length];
        const where = `seed ${seed}, turn ${turn}, ${kind} visit on the ${treeName(page, first)} window`;
        if (kind === "refresh") {
          page.history.pushState({ __NA: true, tree: [treeName(page, first), turn] }, "");
          want.set(page, { __NA: true, tree: [treeName(page, first), turn] });
        } else if (kind === "app") {
          page.history.pushState({ ohmailLocal: turn }, "");
        } else {
          page.history.pushState(null, "");
        }
        markEntry(page, { ohmailStep: turn });
        const expectedState: Record<string, unknown> = {
          ...want.get(page)!,
          ...(kind === "app" ? { ohmailLocal: turn } : {}),
          ohmailStep: turn,
        };
        expect(page.history.state, where).toEqual(expectedState);
        expect(pageMarks(first), where).toEqual(want.get(first));
        expect(pageMarks(second), where).toEqual(want.get(second));
      }
      for (const page of [first, second]) {
        const where = `seed ${seed}, the last bare visit on the ${treeName(page, first)} window`;
        page.history.pushState(null, "");
        markEntry(page, { ohmailEnd: true });
        expect(page.history.state, where).toEqual({
          ...want.get(page)!,
          ohmailEnd: true,
        });
        expect(pageMarks(page), where).toEqual(want.get(page));
      }
    } finally {
      domFirst.window.close();
      domSecond.window.close();
    }
  }
});
