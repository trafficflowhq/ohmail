import { cssRect } from "../geometry/index.js";
import { THREAD_DOM, type ThreadDomNames } from "../reading/reader-seen.js";
import { openingClearance } from "./thread-landing.js";

/**
 * Where a conversation stands for the letter just added at its end, as an opening leaves its last one: at the end
 * while the letter is shorter than the column, else with the letter's top on the reading line, its head in view.
 */
export function endLanding(
  scroller: HTMLElement,
  letter: HTMLElement,
  names: ThreadDomNames = THREAD_DOM,
): number {
  const end = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const top0 = cssRect(scroller).top;
  const top = scroller.scrollTop + cssRect(letter).top - top0 - openingClearance(scroller, names, top0);
  return Math.max(0, Math.min(end, Math.round(top)));
}
