// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LanguageSwitch } from "../src/text/language-switch.js";
import { TextProvider } from "../src/text/index.js";
import type { HostLanguage } from "../src/host/device.js";

const messages = {
  settings: {
    languageAria: "Language",
    languageName: { en: "English", de: "Deutsch" },
  },
};

function draw(language: HostLanguage) {
  return render(
    <TextProvider locale={language.locale} messages={messages} timeZone="UTC">
      <LanguageSwitch language={language} />
    </TextProvider>,
  );
}

describe("the quiet language switch", () => {
  afterEach(cleanup);

  it("offers the closed set with each language's own name", () => {
    draw({ locale: "de", setLocale: vi.fn(async () => {}), adoptLocale: vi.fn(async () => {}) });
    expect(screen.getByRole("button", { name: "EN · English" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "DE · Deutsch" })).toBeTruthy();
  });

  it("calls the host setter and keeps the current option disabled while it writes", async () => {
    let finish!: () => void;
    const setLocale = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    draw({ locale: "de", setLocale, adoptLocale: vi.fn(async () => {}) });
    fireEvent.click(screen.getByRole("button", { name: "EN · English" }));
    expect(setLocale).toHaveBeenCalledWith("en");
    expect((screen.getByRole("button", { name: "DE · Deutsch" }) as HTMLButtonElement).disabled).toBe(true);
    finish();
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "DE · Deutsch" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
  });
});
