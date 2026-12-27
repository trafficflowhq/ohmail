// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

const deferredSetter = (): { setLocale: ReturnType<typeof vi.fn>; reject: (reason?: unknown) => void } => {
  let reject: (reason?: unknown) => void = () => {};
  const setLocale = vi.fn(
    () =>
      new Promise<void>((_resolve, r) => {
        reject = r;
      }),
  );
  return { setLocale, reject: (reason?: unknown) => reject(reason) };
};

describe("a late rejection after the language has already changed", () => {
  afterEach(cleanup);

  it("stays quiet when the host drew another language before the choice failed", async () => {
    const { setLocale, reject } = deferredSetter();
    const language: HostLanguage = { locale: "en", setLocale, adoptLocale: vi.fn(async () => {}) };
    const view = render(
      <TextProvider locale="en" messages={messages} timeZone="UTC">
        <LanguageSwitch language={language} />
      </TextProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "DE · Deutsch" }));
    view.rerender(
      <TextProvider locale="de" messages={messages} timeZone="UTC">
        <LanguageSwitch language={{ ...language, locale: "de" }} />
      </TextProvider>,
    );
    await act(async () => {
      reject(new Error("the door refused"));
    });
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "EN · English" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(setLocale).toHaveBeenCalledTimes(1);
  });

  it("shows Retry when the same locale is still drawn, even with a fresh host object", async () => {
    const { setLocale, reject } = deferredSetter();
    const language: HostLanguage = {
      locale: "en",
      setLocale,
      adoptLocale: vi.fn(async () => {}),
      languageFailed: "Retry",
    };
    const view = render(
      <TextProvider locale="en" messages={messages} timeZone="UTC">
        <LanguageSwitch language={language} />
      </TextProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "DE · Deutsch" }));
    view.rerender(
      <TextProvider locale="en" messages={messages} timeZone="UTC">
        <LanguageSwitch language={{ ...language, locale: "en" }} />
      </TextProvider>,
    );
    await act(async () => {
      reject(new Error("the door refused"));
    });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Retry"));
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "DE · Deutsch" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect(setLocale).toHaveBeenCalledTimes(1);
  });
});
