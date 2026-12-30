/** @vitest-environment jsdom */
/**
 * SETTINGS → TEXT SIZE, ANOTHER WINDOW's CHOICE: a tab that is already open learns the size.
 *
 * Two tabs of one browser share the jar; the `storage` event is the only signal a document gets
 * about a write another document made. The window that only follows stamps the size through the
 * same door a press here uses (`applyTextSize`) and writes the key back never. With the Settings
 * page open, the followed size is the pressed one, so a press compares with what is shown now.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, installShellEnv, mountShell, teardownShellEnv } from "./fixtures/live-walk-shell";
import { getByRole } from "@testing-library/react";
import {
  TEXT_SIZE_KEY,
  UI_ZOOM_VAR,
  installTextSizeApplier,
  stopWindowTextSizeFollowing,
} from "../app/shell/text-size";
import { WEB_PANE_PARTS } from "../app/(product)/mailbox/pane-parts";

const root = (): HTMLElement => document.documentElement;

/** The other tab's write: the jar moves (both tabs share it) and the event names the key. */
function otherTabWrites(value: string | null): void {
  if (value === null) localStorage.removeItem(TEXT_SIZE_KEY);
  else localStorage.setItem(TEXT_SIZE_KEY, value);
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: TEXT_SIZE_KEY, newValue: value, oldValue: null }));
  });
}

/** The size the pressed choice shows, by the segment the pane marks as on. */
function pressed(host: HTMLElement, percent: number): boolean {
  return getByRole(host, "button", { name: `${percent}%` }).getAttribute("aria-pressed") === "true";
}

beforeEach(() => {
  installShellEnv();
  localStorage.clear();
  root().removeAttribute("style");
  installTextSizeApplier(null);
});
afterEach(async () => {
  installTextSizeApplier(null);
  await teardownShellEnv();
  vi.restoreAllMocks();
});
// The follower goes down with the app, the way the other window-wide listeners do.
afterAll(() => stopWindowTextSizeFollowing());

describe("a text size chosen in another window", () => {
  it("is stamped on this window's root, with no write back from this window", () => {
    localStorage.setItem(TEXT_SIZE_KEY, "150");
    const writes = vi.spyOn(Storage.prototype, "setItem");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: TEXT_SIZE_KEY, newValue: "150", oldValue: null }));
    });
    expect(root().style.getPropertyValue(UI_ZOOM_VAR), "this window stamped the followed size").toBe("1.5");
    expect(writes, "the window that only follows never writes the key again").not.toHaveBeenCalled();
  });

  it("leaves another key's change alone", () => {
    localStorage.setItem("ohmail.theme", "dark");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "ohmail.theme", newValue: "dark", oldValue: null }));
    });
    expect(root().style.getPropertyValue(UI_ZOOM_VAR), "a change of another key decides nothing").toBe("");
  });

  it("is the pressed size with the page open, and a press after it still stores and stamps", async () => {
    window.location.hash = "#/settings/general";
    const host = await mountShell([], { general: WEB_PANE_PARTS.general });
    otherTabWrites("150");
    await vi.waitFor(() => expect(pressed(host, 150)).toBe(true));
    await act(async () => {
      getByRole(host, "button", { name: "125%" }).click();
    });
    expect(localStorage.getItem(TEXT_SIZE_KEY)).toBe("125");
    expect(root().style.getPropertyValue(UI_ZOOM_VAR)).toBe("1.25");
  });

  it("leaves the default stamped and pressed when the other tab removes the value", async () => {
    otherTabWrites("150");
    window.location.hash = "#/settings/general";
    const host = await mountShell([], { general: WEB_PANE_PARTS.general });
    otherTabWrites(null);
    await vi.waitFor(() => expect(pressed(host, 100)).toBe(true));
    expect(root().style.getPropertyValue(UI_ZOOM_VAR), "the stamp is gone").toBe("");
  });
});