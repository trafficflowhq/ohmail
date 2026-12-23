/** @vitest-environment jsdom */
/**
 * A WINDOW THE SHELL RELOADED AFTER ITS WEB PROCESS DIED SAYS SO, ONCE. The shell marks the
 * address (`renderer_recovery.rs`'s `RELOADED_MARK`, `reload_uri`); the page takes the mark
 * before its first render, puts the address back with the view it showed, and says one sentence.
 */
/* @reads: apps/desktop/src-tauri/src/renderer_recovery.rs */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRoot, type Root } from "react-dom/client";
import { FrameReports } from "@ohmail/app/frame";
import { within } from "@testing-library/react";

import { RELOADED_PARAM, RELOADED_SAID_FOR_MS, RELOADED_VALUE, RendererReloaded, takeReloadedMark } from "../src/renderer-reloaded.js";
import { DOOR_COPY } from "../src/door-copy.js";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/* The report fades as it leaves; this page has no animations of its own. */
Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

function place(search: string, hash = "", pathname = "/") {
  const calls: string[] = [];
  return {
    calls,
    loc: { search, hash, pathname },
    entries: { state: { kept: true }, replaceState: (_s: unknown, _u: string, url?: string) => { calls.push(url ?? ""); } },
  };
}

describe("takeReloadedMark", () => {
  it("takes the shell's mark once and keeps the view the window showed", () => {
    const p = place("?renderer=reloaded", "#history");
    expect(takeReloadedMark(p.loc, p.entries)).toBe(true);
    expect(p.calls).toEqual(["/#history"]);
  });

  it("an address without the mark is left alone and says nothing", () => {
    const p = place("", "#ohbox");
    expect(takeReloadedMark(p.loc, p.entries)).toBe(false);
    expect(p.calls).toEqual([]);
    const q = place("?renderer=something-else");
    expect(takeReloadedMark(q.loc, q.entries)).toBe(false);
    expect(q.calls).toEqual([]);
  });

  it("another parameter on the address survives the take", () => {
    const p = place("?renderer=reloaded&from=menu", "#screener");
    expect(takeReloadedMark(p.loc, p.entries)).toBe(true);
    expect(p.calls).toEqual(["/?from=menu#screener"]);
  });

  it("reads the mark the shell writes, spelled once on each side", () => {
    const rust = readFileSync(resolve(__dirname, "../src-tauri/src/renderer_recovery.rs"), "utf8");
    expect(rust).toContain(`pub const RELOADED_MARK: &str = "${RELOADED_PARAM}=${RELOADED_VALUE}";`);
  });
});

describe("RendererReloaded", () => {
  let host: HTMLDivElement;
  let root: Root | null = null;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = null;
    host.remove();
  });
  const mount = async (reloaded: boolean, children?: React.ReactNode): Promise<void> => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <React.StrictMode>
          <FrameReports>
            <RendererReloaded reloaded={reloaded} />
            {children}
          </FrameReports>
        </React.StrictMode>,
      );
    });
  };

  it("says the one sentence after a reload, in the polite live region", async () => {
    await mount(true);
    const line = DOOR_COPY.rendererReloaded.replace(/\.$/, "");
    const text = host.textContent ?? "";
    expect(text).toContain(line);
    expect(text.split(line).length - 1).toBe(1);
    const live = [...host.querySelectorAll('[role="status"][aria-live="polite"]')].map((el) => el.textContent);
    expect(live.some((said) => said?.includes(line))).toBe(true);
  });

  it("reads as a status named by the sentence, asks for no press, and leaves by itself", async () => {
    vi.useFakeTimers();
    try {
      await mount(true);
      await act(async () => { vi.advanceTimersByTime(50); });
      const status = within(host).getByRole("status", { name: DOOR_COPY.rendererReloaded });
      expect(within(status).queryByRole("button")).toBeNull();
      await act(async () => { vi.advanceTimersByTime(RELOADED_SAID_FOR_MS - 1000); });
      expect(within(host).getByRole("status", { name: DOOR_COPY.rendererReloaded })).toBe(status);
      await act(async () => { vi.advanceTimersByTime(1000); });
      await act(async () => { vi.advanceTimersByTime(2000); });
      expect(within(host).queryByRole("status", { name: DOOR_COPY.rendererReloaded })).toBeNull();
      expect(host.textContent ?? "").not.toContain(DOOR_COPY.rendererReloaded.replace(/\.$/, ""));
    } finally {
      vi.useRealTimers();
    }
  });

  it("says nothing on an ordinary launch", async () => {
    await mount(false);
    expect(host.textContent ?? "").not.toContain(DOOR_COPY.rendererReloaded.replace(/\.$/, ""));
  });

  it("the sentence is the brief's, in English", () => {
    expect(DOOR_COPY.rendererReloaded).toBe("ohmail's window stopped and was reloaded.");
  });
});
