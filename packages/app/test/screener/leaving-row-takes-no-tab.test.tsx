/** @vitest-environment jsdom */
/** A sender on its way out of the Screener takes no Tab: the keyboard reaches the ones that still wait. */
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { modelOf, mountPlace, sender, type Asked } from "./screener-world.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(() => {
  forgetQuick();
  cleanup();
});

const WAITING = [sender("lena", "Lena Hart"), sender("ivo", "Ivo Brand"), sender("mira", "Mira Kohl")];

it.each([
  [[], "Lena Hart"],
  [["lena"], "Ivo Brand"],
  [["lena", "ivo"], "Mira Kohl"],
] as const)("with %j leaving, the one stop is %s", (leaving, stop) => {
  const asked: Asked = { flushes: 0 };
  mountPlace(
    modelOf(asked, {
      waiting: WAITING,
      waitingCount: 3,
      leavingOf: (id: string) => ((leaving as readonly string[]).includes(id) ? "fade" : undefined),
    }),
  );
  const rows = [...document.querySelectorAll<HTMLElement>(".oh-row-open")];
  expect(rows).toHaveLength(3);
  const stops = rows.filter((row) => row.tabIndex === 0 && row.closest("[inert]") === null);
  expect(stops.map((row) => row.closest(".oh-row")!.textContent)).toEqual([expect.stringContaining(stop)]);
  expect(rows.filter((row) => row.tabIndex === 0)).toHaveLength(1);
});
