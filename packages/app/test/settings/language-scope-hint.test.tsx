/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GeneralPane, generalState } from "../../src/settings/general/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import generalEn from "../../messages/settings-general.en.json" with { type: "json" };

const WORDS: Messages = { settings: settingsEn.settings, ...generalEn } as Messages;
const SETTINGS = settingsEn.settings as Record<string, string>;

function mountLanguage(model: Parameters<typeof GeneralPane>[0]["model"]) {
  return render(
    <TextProvider locale="en" messages={WORDS} timeZone="Europe/Zurich">
      <GeneralPane model={model} showMessages={false} />
    </TextProvider>,
  );
}

/** The SettingLine row that wraps the language Seg group. */
const lineGroup = () => {
  const inner = screen.getByRole("radio", { name: "Deutsch" }).closest("[role=radiogroup]")!;
  return inner.parentElement!.closest("[role=group]")!;
};

/** Follows aria-describedby to the element it names. */
const describedElement = (group: Element) => {
  const ids = group.getAttribute("aria-describedby") ?? "";
  const hit = ids
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id))
    .find(Boolean);
  expect(hit, `aria-describedby="${ids}" names no element`).toBeTruthy();
  return hit!;
};

afterEach(cleanup);

describe("language scope hint", () => {
  it("describes the language row with the local hint", () => {
    const set = vi.fn(() => Promise.resolve(true));
    mountLanguage({
      ...generalState(),
      language: { value: "en", choices: ["en", "de"], local: true, busy: false, set },
    });
    expect(describedElement(lineGroup()).textContent).toBe(SETTINGS.languageHintLocal);
  });

  it("swaps to the account hint when the choice is not local", () => {
    const set = vi.fn(() => Promise.resolve(true));
    const language = { value: "en", choices: ["en", "de"], local: true, busy: false, set };
    const view = mountLanguage({ ...generalState(), language });
    view.rerender(
      <TextProvider locale="en" messages={WORDS} timeZone="Europe/Zurich">
        <GeneralPane
          model={{ ...generalState(), language: { ...language, local: false } }}
          showMessages={false}
        />
      </TextProvider>,
    );
    expect(describedElement(lineGroup()).textContent).toBe(SETTINGS.languageHint);
    const deutsch = screen.getByRole("radio", { name: "Deutsch" });
    expect(deutsch.getAttribute("aria-checked")).toBe("false");
    expect(set).not.toHaveBeenCalled();
  });
});
