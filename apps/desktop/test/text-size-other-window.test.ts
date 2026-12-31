/** @vitest-environment jsdom */
/**
 * SETTINGS → TEXT SIZE, CHOSEN IN ANOTHER DESKTOP WINDOW: a window already open learns the size
 * through the shell's page zoom — the same door a press here uses — and never writes the key
 * back. The desktop counterpart of the webapp's window-wide follower.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEXT_SIZE_KEY, UI_ZOOM_VAR } from "@ohmail/app-logic/text/text-size";
import { armDesktopTextSize } from "../src/text-size-windows.js";

type Asked = { command: string; payload?: Record<string, unknown> };
const host = globalThis as { __TAURI_INTERNALS__?: unknown };

function shell(): Asked[] {
  const asked: Asked[] = [];
  host.__TAURI_INTERNALS__ = {
    invoke: async (command: string, payload?: Record<string, unknown>) => {
      asked.push({ command, payload });
      return null;
    },
    transformCallback: () => 0,
  };
  return asked;
}

/** Another window's write: the jar moves (all windows share it) and the event names the key. */
function otherWindowWrites(value: string | null): void {
  if (value === null) localStorage.removeItem(TEXT_SIZE_KEY);
  else localStorage.setItem(TEXT_SIZE_KEY, value);
  window.dispatchEvent(new StorageEvent("storage", { key: TEXT_SIZE_KEY, newValue: value, oldValue: null }));
}

let stop: (() => void) | null = null;

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("style");
});

afterEach(() => {
  stop?.();
  stop = null;
  delete host.__TAURI_INTERNALS__;
  document.documentElement.removeAttribute("style");
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("a text size chosen in another desktop window", () => {
  it("reaches the shell as its page zoom, and the page carries no stamp", async () => {
    const asked = shell();
    stop = armDesktopTextSize();
    otherWindowWrites("150");
    await vi.waitFor(() => expect(asked).toEqual([{ command: "set_text_size", payload: { percent: 150 } }]));
    expect(document.documentElement.style.getPropertyValue(UI_ZOOM_VAR)).toBe("");
  });

  it("follows a removed value as the default percent", async () => {
    const asked = shell();
    stop = armDesktopTextSize();
    localStorage.setItem(TEXT_SIZE_KEY, "150");
    localStorage.removeItem(TEXT_SIZE_KEY);
    window.dispatchEvent(new StorageEvent("storage", { key: TEXT_SIZE_KEY, newValue: null, oldValue: "150" }));
    await vi.waitFor(() => expect(asked).toEqual([{ command: "set_text_size", payload: { percent: 100 } }]));
  });

  it("leaves another key's change alone", () => {
    const asked = shell();
    stop = armDesktopTextSize();
    localStorage.setItem("ohmail.theme", "dark");
    window.dispatchEvent(new StorageEvent("storage", { key: "ohmail.theme", newValue: "dark", oldValue: null }));
    expect(asked, "a change of another key sends nothing").toEqual([]);
  });

  it("a window that only follows never writes the key back", () => {
    shell();
    stop = armDesktopTextSize();
    localStorage.setItem(TEXT_SIZE_KEY, "150");
    const writes = vi.spyOn(Storage.prototype, "setItem");
    window.dispatchEvent(new StorageEvent("storage", { key: TEXT_SIZE_KEY, newValue: "150", oldValue: null }));
    expect(writes).not.toHaveBeenCalled();
  });

  it("sends nothing after the returned function ran", () => {
    const asked = shell();
    const done = armDesktopTextSize();
    done();
    localStorage.setItem(TEXT_SIZE_KEY, "150");
    window.dispatchEvent(new StorageEvent("storage", { key: TEXT_SIZE_KEY, newValue: "150", oldValue: null }));
    expect(asked, "the follower is down").toEqual([]);
  });
});
