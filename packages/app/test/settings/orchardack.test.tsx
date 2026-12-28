/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OhboxSheet } from "../../src/settings/screener/OhboxSheet.js";
import type { ScreenerOhbox } from "../../src/settings/screener/model.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import settingsEn from "../../messages/settings.en.json" with { type: "json" };

const EN: Messages = settingsEn as Messages;

afterEach(cleanup);

function ohboxFixture(overrides: Partial<ScreenerOhbox> = {}): ScreenerOhbox {
  return {
    relevant: true,
    impersonation: null,
    note: null,
    bar: "Custom",
    defaultBar: "Original English default",
    change: vi.fn(async () => false),
    saveBar: vi.fn(async () => ({ bar: null, travelled: false })),
    ...overrides,
  };
}

function draw(ohbox: ScreenerOhbox) {
  return render(
    <TextProvider locale="en" messages={EN} timeZone="UTC">
      <OhboxSheet ohbox={ohbox} />
    </TextProvider>,
  );
}

const SAVED = EN.settings.screening.saved;

/** The saved words are said: one status region carries them, and its copy stops being hidden from readers. */
async function expectSavedSaid() {
  await vi.waitFor(() => {
    const said = screen.getAllByRole("status").filter((node) => node.textContent === SAVED);
    expect(said).toHaveLength(1);
  });
  await vi.waitFor(() => {
    const copies = Array.from(document.querySelectorAll(".oh-settingnote-copy"));
    const copy = copies.find((node) => node.textContent?.includes(SAVED));
    expect(copy?.getAttribute("aria-hidden")).not.toBe("true");
  });
}

describe("a local save of what reaches the Ohbox is said", () => {
  it("draws the saved words in a status region after the relevance switch is saved", async () => {
    draw(ohboxFixture());
    await act(async () => {
      fireEvent.click(screen.getByRole("switch"));
    });
    await expectSavedSaid();
  });

  it("draws the saved words in a status region when the default wording is restored", async () => {
    draw(ohboxFixture());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: EN.settings.screening.reset }));
    });
    await expectSavedSaid();
  });

  it("stays silent when the switch change travelled to the server", async () => {
    draw(ohboxFixture({ change: vi.fn(async () => true) }));
    await act(async () => {
      fireEvent.click(screen.getByRole("switch"));
    });
    expect(screen.queryByText(SAVED)).toBeNull();
    expect(screen.queryAllByRole("status")).toHaveLength(0);
  });
});
