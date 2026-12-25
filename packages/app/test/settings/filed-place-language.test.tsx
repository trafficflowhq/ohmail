/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FiledSheet } from "../../src/settings/screener/FiledSheet.js";
import type { ScreenerFiled } from "../../src/settings/screener/model.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import sharedDe from "../../messages/shared.de.json" with { type: "json" };
import settingsDe from "../../messages/settings.de.json" with { type: "json" };

const WORDS: Messages = { ...(sharedDe as Messages), ...(settingsDe as Messages) };

afterEach(cleanup);

function drawn(filed: ScreenerFiled) {
  return render(
    <TextProvider locale="de" messages={WORDS} timeZone="UTC">
      <FiledSheet filed={filed} />
    </TextProvider>,
  );
}

function filed(letters: ScreenerFiled["letters"]): ScreenerFiled {
  return { letters, more: false, putBack: vi.fn() };
}

function review() {
  fireEvent.click(screen.getByRole("button", { name: "Ansehen" }));
}

describe("the auto-filed rows name their place as the catalogue knows it", () => {
  it("reads a filed letter's folder through the place words", () => {
    drawn(
      filed([
        { id: "one", from: "A", subject: "B", to: "ohmail/Receipts" },
        { id: "two", from: "C", subject: "D", to: "ohmail/Quarantine" },
      ]),
    );
    review();
    expect(screen.queryByText("A · B · in Belege")).toBeTruthy();
    expect(screen.queryByText("C · D · in Spam")).toBeTruthy();
  });

  it("keeps a destination the place words already name as it was", () => {
    drawn(filed([{ id: "three", from: "E", subject: "F", to: "spam" }]));
    review();
    expect(screen.queryByText("E · F · in Spam")).toBeTruthy();
  });
});
