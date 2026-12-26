/** How a test picks a day in the one month a day is chosen in: by its full name, over as many months as it stands away. */
import { fireEvent, within } from "@testing-library/react";
import { dayLong, monthName } from "@ohmail/app-logic/calendar";
import sharedDe from "../../messages/shared.de.json" with { type: "json" };
import sharedEn from "../../messages/shared.en.json" with { type: "json" };

interface Said {
  readonly locale?: "en" | "de";
  /** The year the page is in: a day of another year names its own. */
  readonly thisYear?: string;
}

/** The day `id` ("2026-11-20") in the month `scope` shows, with whatever it says after its name. */
export function dayIn(scope: HTMLElement, id: string, { locale = "en", thisYear = "2026" }: Said = {}) {
  const said = dayLong(id, locale, thisYear);
  return within(scope).getByRole<HTMLButtonElement>("button", {
    name: (name) => name === said || name.startsWith(`${said}, `),
  });
}

/** Goes to the day's month by the month's own ways on, and presses the day. */
export function pickDay(scope: HTMLElement, id: string, said: Said = {}): void {
  const { locale = "en", thisYear = "2026" } = said;
  const words = (locale === "de" ? sharedDe : sharedEn).dayPicker;
  const wanted = monthName(id.slice(0, 7), locale, thisYear);
  const shown = () => within(scope).getByRole("grid").getAttribute("aria-label");
  const months = Array.from({ length: 24 * 12 }, (_, i) =>
    monthName(`${2015 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`, locale, thisYear),
  );
  for (let left = months.length; shown() !== wanted && left > 0; left--) {
    const word = months.indexOf(shown() ?? "") > months.indexOf(wanted) ? words.before : words.after;
    fireEvent.click(within(scope).getByRole("button", { name: word }));
  }
  fireEvent.click(dayIn(scope, id, said));
}
