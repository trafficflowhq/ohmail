/**
 * A hidden window that still reports focus: the emitter must not mistake a hidden window for a
 * focused one. Only a window the person is actually looking at holds the notice back.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { desktopEmitterFor } from "../src/notice-emitter";

describe("the emitter on a hidden window", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("posts the notice when the window is hidden but reports focus", async () => {
    vi.stubGlobal("document", { visibilityState: "hidden", hasFocus: () => true });
    const invoke = vi.fn(async (_name: string, _payload?: unknown) => undefined);
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke, transformCallback: () => 1 });
    const writer = { document: 2, session: 3 };
    expect(await desktopEmitterFor(writer).post({ kind: "ohbox", count: 1 }, () => true, "arrived")).toBe(true);
    expect(invoke.mock.calls.filter(([name]) => name === "notify")).toHaveLength(1);
    expect(invoke).toHaveBeenCalledWith("notify", {
      notice: { kind: "ohbox", count: 1 },
      opening: { ...writer, letter: "arrived" },
    });
  });

  it("holds the notice when the window is visible and focused", async () => {
    vi.stubGlobal("document", { visibilityState: "visible", hasFocus: () => true });
    const invoke = vi.fn(async (_name: string, _payload?: unknown) => undefined);
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke, transformCallback: () => 1 });
    const writer = { document: 2, session: 3 };
    expect(await desktopEmitterFor(writer).post({ kind: "ohbox", count: 1 }, () => true, "arrived")).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });
});
