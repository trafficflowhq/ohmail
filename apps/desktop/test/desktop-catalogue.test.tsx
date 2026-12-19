/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import * as React from "react";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { useTranslations } from "use-intl";

const asked = vi.hoisted(() => [] as string[]);
vi.mock("../../webapp/messages/en.json", async () => {
  asked.push("en");
  return { ...await vi.importActual("../../webapp/messages/en.json") };
});
vi.mock("../../webapp/messages/de.json", async () => {
  asked.push("de");
  return { ...await vi.importActual("../../webapp/messages/de.json") };
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("opens in stored German with only German loaded and changes the mounted labels on demand", async () => {
  localStorage.setItem("ohmail.locale", "de");
  const { DesktopLocale, useAppLocale } = await import("../src/DesktopLocale.js");
  function Label() {
    const t = useTranslations("settings");
    const { setLocale } = useAppLocale()!;
    return <button onClick={() => void setLocale("en")}>{t("general")}</button>;
  }
  render(<DesktopLocale><Label /></DesktopLocale>);
  const label = screen.getByRole("button", { name: "Allgemein" });
  expect(asked).toEqual(["de"]);
  fireEvent.click(label);
  expect(await screen.findByRole("button", { name: "General" })).toBe(label);
  expect(asked).toEqual(["de", "en"]);
  expect(document.documentElement.lang).toBe("en");
});
