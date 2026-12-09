/** @vitest-environment jsdom */
/**
 * A TAB THAT IS ALREADY OPEN LEARNS THE APPEARANCE THE OTHER TAB CHOSE.

 * Both tabs of one browser profile share the same jar, and the appearance is adopted ONCE, at
 * mount: the tab that was open before the choice was made never reads the jar again, so it keeps
 * the colours it stamped until it is reloaded. `window`'s `storage` event is the only signal a
 * document gets about a write made by another document of the same origin, and the provider
 * listened to nothing.
 *
 * The adoption goes through the same `setStored` a press uses, so the stamp effect remains the
 * only place `<html data-theme>` is written and the crossfade still owns the paint.
 *
 * ── THE MUTATIONS THIS FILE WAS WATCHED AGAINST ───────────────────────────────────────────────
 *
 *  · drop the `window.addEventListener("storage", …)` effect entirely → "the second tab follows
 *    the first" goes red: the stamp stays `dark`;
 *  · `event.key !== storageKey` → no key check → "a write to another key decides nothing" goes
 *    red: a scheme-shaped value under somebody else's key repaints this tab;
 *  · gate on `persistence === "door"` → `"door"` unconditionally → "no door, no adoption" goes
 *    red: a provider that persists nothing starts wearing a jar it never reads.
 */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { ThemeProvider, useTheme, type ThemeContextValue } from "@ohmail/ui";
import { jarDoor } from "./storage-door.js";

let ctx: ThemeContextValue | null = null;
function Probe() {
  ctx = useTheme();
  return <span data-testid="probe">{ctx.preference}</span>;
}

function theme(): ThemeContextValue {
  if (ctx === null) throw new Error("no ThemeProvider is mounted");
  return ctx;
}

/** The other tab's write, as the browser reports it: the jar moves, the event names it. */
function otherTabWrites(jar: Storage, key: string, value: string | null): void {
  if (value === null) jar.removeItem(key);
  else jar.setItem(key, value);
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: value, oldValue: null }));
  });
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  ctx = null;
});

describe("the second tab", () => {
  it("follows the scheme the first tab chose, without a reload", () => {
    const jar = new Map<string, string>();
    const ownJar = {
      get length() {
        return jar.size;
      },
      clear: () => jar.clear(),
      getItem: (k: string) => jar.get(k) ?? null,
      key: (i: number) => [...jar.keys()][i] ?? null,
      removeItem: (k: string) => void jar.delete(k),
      setItem: (k: string, v: string) => void jar.set(k, v),
    } as Storage;
    const door = jarDoor(ownJar);

    render(
      <ThemeProvider storage={door}>
        <Probe />
      </ThemeProvider>,
    );
    // This tab chooses Dark, exactly as the rail's control does.
    act(() => theme().setTheme("dark"));
    expect(document.documentElement.dataset.theme).toBe("dark");

    // The other tab — a document this provider cannot see — chooses Light.
    otherTabWrites(ownJar, "ohmail.theme", "light");

    expect(theme().preference, "the already-open tab adopted the other tab's choice").toBe("light");
    expect(theme().resolved).toBe("light");
    expect(document.documentElement.dataset.theme, "no reload happened").toBe("light");
  });

  it("keeps the latest stored choice when notification delivery is delayed", () => {
    const jar = window.localStorage;
    const door = jarDoor(jar);
    render(
      <ThemeProvider storage={door}>
        <Probe />
      </ThemeProvider>,
    );
    act(() => theme().setTheme("system"));
    jar.setItem("ohmail.theme", "dark");
    const before = door.calls.filter((call) => call.startsWith("set ")).length;
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "ohmail.theme", newValue: "light" }));
    });
    expect(theme().preference).toBe("dark");
    expect(jar.getItem("ohmail.theme")).toBe("dark");
    expect(door.calls.filter((call) => call.startsWith("set "))).toHaveLength(before);
  });

  it("a write to another key decides nothing about the scheme", () => {
    const jar = new Map<string, string>();
    const ownJar = {
      get length() {
        return jar.size;
      },
      clear: () => jar.clear(),
      getItem: (k: string) => jar.get(k) ?? null,
      key: (i: number) => [...jar.keys()][i] ?? null,
      removeItem: (k: string) => void jar.delete(k),
      setItem: (k: string, v: string) => void jar.set(k, v),
    } as Storage;
    render(
      <ThemeProvider storage={jarDoor(ownJar)}>
        <Probe />
      </ThemeProvider>,
    );
    act(() => theme().setTheme("dark"));

    // A scheme-shaped value under a key this provider does not keep: the key check is what stops it.
    otherTabWrites(ownJar, "ohmail.theme.mirror", "light");
    expect(theme().preference).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("a value the rule does not recognise is not adopted", () => {
    render(
      <ThemeProvider storage={jarDoor(window.localStorage)}>
        <Probe />
      </ThemeProvider>,
    );
    act(() => theme().setTheme("dark"));

    otherTabWrites(window.localStorage, "ohmail.theme", "blue");
    expect(theme().preference).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");

    otherTabWrites(window.localStorage, "ohmail.theme", null);
    expect(theme().preference).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("a provider with no door does not wear a jar it never reads", () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    act(() => theme().setTheme("dark"));
    expect(theme().persistence).toBe("unpersisted");

    window.localStorage.setItem("ohmail.theme", "light");
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: "ohmail.theme", newValue: "light", oldValue: "dark" }),
      );
    });
    expect(theme().preference).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});
