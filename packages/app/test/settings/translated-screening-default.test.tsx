/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OhboxSheet } from "../../src/settings/screener/OhboxSheet.js";
import type { ScreenerOhbox } from "../../src/settings/screener/model.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import settingsDe from "../../messages/settings.de.json" with { type: "json" };

const EN: Messages = settingsEn as Messages;
const DE: Messages = settingsDe as Messages;

afterEach(cleanup);

/** A save that answers only when the test says, so the language can change while it waits. */
function deferredSave() {
  const calls: Array<string | null> = [];
  let settle!: (landed: { bar: string | null; travelled: boolean }) => void;
  const pending = new Promise<{ bar: string | null; travelled: boolean }>((resolve) => {
    settle = resolve;
  });
  const saveBar = vi.fn((next: string | null) => {
    calls.push(next);
    return pending;
  });
  return { calls, saveBar, settle };
}

type SaveBar = (next: string | null) => Promise<{ bar: string | null; travelled: boolean }>;

function ohboxFixture(saveBar: SaveBar): ScreenerOhbox {
  return {
    relevant: true,
    impersonation: null,
    note: null,
    bar: "Custom",
    defaultBar: "Original English default",
    change: vi.fn(async () => false),
    saveBar,
  };
}

function drawn(locale: "en" | "de", ohbox: ScreenerOhbox) {
  return render(
    <TextProvider locale={locale} messages={locale === "en" ? EN : DE} timeZone="UTC">
      <OhboxSheet ohbox={ohbox} />
    </TextProvider>,
  );
}

function box(): HTMLTextAreaElement {
  const el = document.querySelector<HTMLTextAreaElement>('textarea[name="ohbox-bar"]');
  if (!el) throw new Error("no words box on the sheet");
  return el;
}

describe("the words box follows the language when a reset lands", () => {
  it("seeds the reset with the language current when the save answers, not the one at the press", async () => {
    const save = deferredSave();
    const ohbox = ohboxFixture(save.saveBar);
    const view = drawn("en", ohbox);
    fireEvent.click(screen.getByRole("button", { name: "Use the default" }));
    view.rerender(
      <TextProvider locale="de" messages={DE} timeZone="UTC">
        <OhboxSheet ohbox={ohbox} />
      </TextProvider>,
    );
    await act(async () => {
      save.settle({ bar: null, travelled: false });
    });
    expect(save.calls).toEqual([null]);
    expect(box().value).toBe(settingsDe.settings.screening.defaultBar);
  });

  it("keeps the server's own words over the language switch while they save", async () => {
    const save = deferredSave();
    const ohbox = ohboxFixture(save.saveBar);
    const view = drawn("en", ohbox);
    fireEvent.change(box(), { target: { value: "Custom two" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    view.rerender(
      <TextProvider locale="de" messages={DE} timeZone="UTC">
        <OhboxSheet ohbox={ohbox} />
      </TextProvider>,
    );
    await act(async () => {
      save.settle({ bar: "Custom two", travelled: false });
    });
    expect(save.calls).toEqual(["Custom two"]);
    expect(box().value).toBe("Custom two");
  });
});
