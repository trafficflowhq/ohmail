/** In ohcal, the calendar's `use-later-letters`: no letter is kept there, and nothing is said of an event. */
import type * as Letters from "../../../../packages/app/src/calendar/use-later-letters.js";

export const useLaterLetters: typeof Letters.useLaterLetters = () => undefined;
