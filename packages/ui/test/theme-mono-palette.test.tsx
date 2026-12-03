/** @vitest-environment jsdom */
/**
 * The look's rename and Mono's palette in the ThemeProvider: a face stored under the look's former name is worn as
 * Mono and rewritten as "mono" (by the provider and by the pre-paint script); a chosen palette is painted as one
 * scoped style while Mono is worn, kept for the next boot, removed for Standard and for paper, and never painted
 * while Mono follows the desktop theme.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { ThemeProvider, themeInitScript, useTheme, type MonoFollowSource } from "@ohmail/ui";
import { jarDoor } from "./storage-door.js";

let controls: ReturnType<typeof useTheme> | null = null;
function Probe() {
  controls = useTheme();
  return null;
}

const mount = (follows?: MonoFollowSource) =>
  render(
    <ThemeProvider faces storage={jarDoor()} monoFollows={follows}>
      <Probe />
    </ThemeProvider>,
  );

const style = () => document.getElementById("ohmail-mono-palette");
/** The palette's sets load on demand: wait for what the paint should have done. */
const until = (check: () => void) => act(() => vi.waitFor(check, { timeout: 5000 }));
/** Let a load that should paint nothing finish too. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 300)));

afterEach(() => {
  cleanup();
  controls = null;
  window.localStorage.clear();
  style()?.remove();
  delete document.documentElement.dataset.face;
  delete document.documentElement.dataset.theme;
});

describe("the look's former stored name", () => {
  it("is worn as Mono and written back as mono, on the device pin and the account mirror", () => {
    window.localStorage.setItem("ohmail.face", "ohmarchy");
    window.localStorage.setItem("ohmail.face.account", "ohmarchy");
    mount();
    expect(controls!.face).toBe("mono");
    expect(controls!.facePreference).toBe("mono");
    expect(controls!.accountFace).toBe("mono");
    expect(document.documentElement.dataset.face).toBe("mono");
    expect(window.localStorage.getItem("ohmail.face")).toBe("mono");
    expect(window.localStorage.getItem("ohmail.face.account")).toBe("mono");
  });

  it("is stamped as Mono by the pre-paint script, from either key", () => {
    for (const key of ["ohmail.face", "ohmail.face.account"]) {
      window.localStorage.clear();
      delete document.documentElement.dataset.face;
      window.localStorage.setItem(key, "ohmarchy");
      new Function(themeInitScript("ohmail.theme", { faces: true, deferLinuxFace: true }))();
      expect(document.documentElement.dataset.face, key).toBe("mono");
    }
  });
});

describe("Mono's palette", () => {
  it("paints the chosen palette while Mono is worn, keeps it for the next boot, and drops it for Standard", async () => {
    window.localStorage.setItem("ohmail.face", "mono");
    mount();
    expect(controls!.palette).toBeNull();
    act(() => controls!.setPalette("everforest"));
    await until(() => expect(style()).not.toBeNull());
    expect(window.localStorage.getItem("ohmail.palette")).toBe("everforest");
    expect(style()?.textContent).toContain(':root[data-face="mono"]');
    expect(style()?.textContent).toContain("#2d353b"); // Everforest's own ground
    expect(window.localStorage.getItem("ohmail.palette.css")).toBe(style()?.textContent);

    act(() => controls!.setPalette(null));
    await settle();
    expect(style()).toBeNull();
    expect(window.localStorage.getItem("ohmail.palette")).toBeNull();
    expect(window.localStorage.getItem("ohmail.palette.css")).toBeNull();
  });

  it("is not worn on paper, and comes back with Mono", async () => {
    window.localStorage.setItem("ohmail.face", "mono");
    window.localStorage.setItem("ohmail.palette", "nord");
    mount();
    await until(() => expect(style()).not.toBeNull());
    act(() => controls!.setFace("paper", true));
    await settle();
    expect(style()).toBeNull();
    expect(window.localStorage.getItem("ohmail.palette")).toBe("nord");
    act(() => controls!.setFace("mono", true));
    await until(() => expect(style()).not.toBeNull());
    expect(style()?.textContent).toContain(':root[data-face="mono"]');
  });

  it("reads a palette this build does not carry as Standard", async () => {
    window.localStorage.setItem("ohmail.face", "mono");
    window.localStorage.setItem("ohmail.palette", "not-a-theme");
    mount();
    await settle();
    expect(controls!.palette).toBeNull();
    expect(style()).toBeNull();
  });

  it("is never painted while Mono follows the desktop theme", async () => {
    window.localStorage.setItem("ohmail.face", "mono");
    window.localStorage.setItem("ohmail.palette", "nord");
    mount({ get: () => true, subscribe: () => () => undefined });
    await settle();
    expect(controls!.monoFollows).toBe(true);
    expect(style()).toBeNull();
  });

  it("is painted before the first frame from the kept rule", () => {
    window.localStorage.setItem("ohmail.face", "mono");
    window.localStorage.setItem(
      "ohmail.palette.css",
      ':root[data-face="mono"] { --panel: #123456 !important; }',
    );
    new Function(themeInitScript("ohmail.theme", { faces: true, deferLinuxFace: true }))();
    expect(style()?.textContent).toContain("#123456");
  });
});
