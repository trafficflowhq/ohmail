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

describe("the failed-choice note when the host adopts the requested language", () => {
  afterEach(cleanup);

  it("the settled alert clears once the host locale becomes the requested one, and stays cleared", async () => {
    const setLocale = vi.fn(async () => {
      throw new Error("the door refused");
    });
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
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Retry"));

    view.rerender(
      <TextProvider locale="de" messages={messages} timeZone="UTC">
        <LanguageSwitch language={{ ...language, locale: "de" }} />
      </TextProvider>,
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

    view.rerender(
      <TextProvider locale="en" messages={messages} timeZone="UTC">
        <LanguageSwitch language={language} />
      </TextProvider>,
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "EN · English" })).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(setLocale).toHaveBeenCalledTimes(1);
  });

  it("a new host object for the same locale keeps the settled note", async () => {
    const setLocale = vi.fn(async () => {
      throw new Error("the door refused");
    });
    const adoptLocale = vi.fn(async () => {});
    const language: HostLanguage = {
      locale: "en",
      setLocale,
      adoptLocale,
      languageFailed: "Retry",
    };
    const view = render(
      <TextProvider locale="en" messages={messages} timeZone="UTC">
        <LanguageSwitch language={language} />
      </TextProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "DE · Deutsch" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Retry"));

    view.rerender(
      <TextProvider locale="en" messages={messages} timeZone="UTC">
        <LanguageSwitch language={{ ...language, locale: "en" }} />
      </TextProvider>,
    );
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Retry"));
    expect(setLocale).toHaveBeenCalledTimes(1);
    expect(adoptLocale).not.toHaveBeenCalled();
  });
});
