/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GeneralPane, generalState, type GeneralModel } from "../../src/settings/general/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import generalDe from "../../messages/settings-general.de.json" with { type: "json" };
import generalEn from "../../messages/settings-general.en.json" with { type: "json" };
import settingsDe from "../../messages/settings.de.json" with { type: "json" };
import settingsEn from "../../messages/settings.en.json" with { type: "json" };

const WORDS: Record<"en" | "de", Messages> = {
  en: { settings: settingsEn.settings, ...generalEn } as Messages,
  de: { settings: settingsDe.settings, ...generalDe } as Messages,
};

type Locale = "en" | "de";
type Theme = "light" | "system" | "dark";

const words = (locale: Locale) => (locale === "en" ? settingsEn.settings : settingsDe.settings);
const look = (locale: Locale) => (locale === "en" ? generalEn.settingsGeneral : generalDe.settingsGeneral);
const langName = (locale: Locale, id: Locale) => words(locale).languageName[id];
const themeName = (locale: Locale, theme: Theme) => {
  const w = words(locale);
  return theme === "light" ? w.themeLight : theme === "system" ? w.themeAuto : w.themeDark;
};
const sizeName = (locale: Locale, n: number) => words(locale).textSizeValue.replace("{n}", String(n));

/** The line of that name (a segmented control inside it is a group of the same name). */
const group = (name: string) => screen.getAllByRole("group", { name })[0]!;
const pressedIn = (name: string) =>
  within(group(name))
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-pressed") === "true");

/** The one of two that is taken, on its own switch. */
const checkedIn = (name: string) =>
  within(screen.getByRole("radiogroup", { name })).getAllByRole("radio", { checked: true });

/** One stream of draws from a seed, the same everywhere in the walk. */
function draws(seed: number) {
  let s = seed >>> 0;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
}

const STEPS = 32;
const THEMES: Theme[] = ["light", "system", "dark"];
const SIZES = [90, 100, 110, 125, 150];

/**
 * One open General pane, walked through language flips, theme picks and size picks.
 * Every step keeps the pane under control: locale, theme and size live here, the setters report back.
 */
async function walk(seed: number) {
  const pick = draws(seed);
  const themeSet = vi.fn();
  const sizeSet = vi.fn();
  let settle!: (ok: boolean) => void;
  const languageSet = vi.fn(
    () =>
      new Promise<boolean>((yes, no) => {
        settle = (ok) => (ok ? yes(true) : no(new Error("refused")));
      }),
  );
  let locale: Locale = "en";
  let theme: Theme = "light";
  let size = 100;
  let failure: { line: string } | null = null;
  let firstRefusal = false;
  const model = (): GeneralModel => {
    const base = generalState();
    return {
      ...base,
      language: { ...base.language, value: locale, set: languageSet },
      theme: { ...base.theme, value: theme, set: themeSet },
      textSize: { ...base.textSize, value: size, set: sizeSet },
    };
  };
  const view = () => (
    <TextProvider locale={locale} messages={WORDS[locale]} timeZone="Europe/Zurich">
      <GeneralPane model={model()} showMessages={false} />
    </TextProvider>
  );
  const made = render(view());
  for (let step = 0; step < STEPS; step++) {
    try {
      const action = pick(3);
      if (action === 0) {
        // A language flip to the other tongue, refused one draw in four.
        const other: Locale = locale === "en" ? "de" : "en";
        const before = languageSet.mock.calls.length;
        fireEvent.click(screen.getByRole("radio", { name: langName(locale, other) }));
        expect(languageSet).toHaveBeenCalledTimes(before + 1);
        expect(languageSet).toHaveBeenLastCalledWith(other);
        const refuses = pick(4) === 0;
        await act(async () => {
          settle(!refuses);
        });
        if (refuses) {
          const w = words(locale);
          // The word and the line share one paragraph; the word is wrapped by a trailing dot.
          const said = screen.getByText(w.languageFailed, { exact: false });
          expect(said.textContent).toContain(w.notSaved);
          failure = { line: w.languageFailed };
          if (!firstRefusal) {
            firstRefusal = true;
            // A refusal leaves the pane in the language it was already in.
            expect(screen.getByRole("heading", { name: look(locale).appearance })).toBeTruthy();
          }
        } else {
          if (failure) {
            expect(screen.queryByText(failure.line, { exact: false })).toBeNull();
            failure = null;
          }
          locale = other;
          made.rerender(view());
        }
      } else if (action === 1) {
        // A theme pick; pressing the pressed one writes nothing.
        const next = THEMES[pick(3)]!;
        const before = themeSet.mock.calls.length;
        fireEvent.click(
          within(group(words(locale).themeAria)).getByRole("button", { name: themeName(locale, next) }),
        );
        if (next === theme) {
          expect(themeSet).toHaveBeenCalledTimes(before);
        } else {
          expect(themeSet).toHaveBeenCalledTimes(before + 1);
          expect(themeSet).toHaveBeenLastCalledWith(next);
          theme = next;
          made.rerender(view());
        }
      } else {
        // A size pick; pressing the pressed one writes nothing.
        const next = SIZES[pick(5)]!;
        const before = sizeSet.mock.calls.length;
        fireEvent.click(
          within(group(words(locale).textSizeAria)).getByRole("button", { name: sizeName(locale, next) }),
        );
        if (next === size) {
          expect(sizeSet).toHaveBeenCalledTimes(before);
        } else {
          expect(sizeSet).toHaveBeenCalledTimes(before + 1);
          expect(sizeSet).toHaveBeenLastCalledWith(next);
          size = next;
          made.rerender(view());
        }
      }
      // After every step the pane speaks the current language, and exactly one choice in each
      // of the three segments is pressed, with the label of the current catalogue.
      const w = words(locale);
      expect(screen.getByRole("heading", { name: look(locale).appearance })).toBeTruthy();
      expect(checkedIn(w.languageAria)).toHaveLength(1);
      expect(pressedIn(w.themeAria)).toHaveLength(1);
      expect(pressedIn(w.textSizeAria)).toHaveLength(1);
      expect(checkedIn(w.languageAria)[0]!.textContent).toBe(langName(locale, locale));
      expect(pressedIn(w.themeAria)[0]!.textContent).toBe(themeName(locale, theme));
      expect(pressedIn(w.textSizeAria)[0]!.textContent).toBe(sizeName(locale, size));
    } catch (error) {
      throw new Error(`seed ${seed}, step ${step}: ${String(error)}`);
    }
  }
  cleanup();
}

afterEach(cleanup);

describe("General, one open pane through live language and look choices", () => {
  it("keeps the choices and the sheet honest on a walk from seed forty", () => walk(40));
  it("keeps the choices and the sheet honest on a walk from seed forty-one", () => walk(41));
});
