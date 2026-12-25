// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LanguageSwitch } from "../../src/text/language-switch.js";
import { TextProvider } from "../../src/text/index.js";
import type { HostLanguage } from "../../src/host/device.js";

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

/** A promise whose resolution only the test controls. */
function held() {
  let settle!: () => void;
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

function ariaBusy(language: HostLanguage, container: HTMLElement): string | null {
  return container.firstElementChild?.getAttribute("aria-busy") ?? null;
}

describe("the language door when a change throws", () => {
  afterEach(cleanup);

  it("a synchronous setter throw shows Retry, clears busy, and a held retry disables the choices until it resolves", async () => {
    const hold = held();
    const setLocale = vi.fn(() => {
      throw new Error("the door refused");
    });
    const language: HostLanguage = {
      locale: "en",
      setLocale,
      adoptLocale: vi.fn(async () => {}),
      languageFailed: "Retry",
    };
    const view = draw(language);
    fireEvent.click(screen.getByRole("button", { name: "DE · Deutsch" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Retry"));
    expect(ariaBusy(language, view.container)).toBe("false");

    setLocale.mockImplementation(() => hold.promise);
    fireEvent.click(screen.getByRole("button", { name: "DE · Deutsch" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("button", { name: "EN · English" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "DE · Deutsch" }) as HTMLButtonElement).disabled).toBe(true);

    hold.settle();
    await waitFor(() => expect(ariaBusy(language, view.container)).toBe("false"));
    expect(screen.queryByRole("alert")).toBeNull();
    view.rerender(
      <TextProvider locale="de" messages={messages} timeZone="UTC">
        <LanguageSwitch language={{ ...language, locale: "de" }} />
      </TextProvider>,
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a rejected setter after a settled write shows Retry again", async () => {
    const setLocale = vi.fn(async () => {
      throw new Error("the door refused again");
    });
    const language: HostLanguage = {
      locale: "de",
      setLocale,
      adoptLocale: vi.fn(async () => {}),
      languageFailed: "Retry",
    };
    const view = draw(language);
    fireEvent.click(screen.getByRole("button", { name: "EN · English" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Retry"));
    expect(ariaBusy(language, view.container)).toBe("false");
  });
});
