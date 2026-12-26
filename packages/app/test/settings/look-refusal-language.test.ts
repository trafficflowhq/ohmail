/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useFaceSettings } from "../../src/settings/browser/face-settings.js";

const themeSpies = vi.hoisted(() => ({ setFace: vi.fn(), adoptAccountFace: vi.fn() }));

vi.mock("../../src/mail-state/account-display.js", () => ({ useAccountDisplay: () => null }));

vi.mock("../../src/settings/general/boot-face.js", () => ({
  newFaceEdits: () => ({
    pending: null,
    chosen: null,
    confirmed: null,
    pin: null,
    pinExplicit: false,
  }),
}));

vi.mock("@ohmail/ui/theme", () => ({
  useTheme: () => ({
    face: "paper",
    resolved: "paper",
    facePreference: null,
    accountFace: null,
    deviceFaceExplicit: false,
    palette: null,
    setPalette: vi.fn(),
    monoFollows: false,
    layoutEnabled: false,
    setFace: themeSpies.setFace,
    adoptAccountFace: themeSpies.adoptAccountFace,
  }),
}));

afterEach(cleanup);

/** A write that stays pending until the test refuses it. */
function startRefused() {
  let rejectWrite: (reason: Error) => void = () => undefined;
  const write = new Promise<null>((_settle, refuse) => {
    rejectWrite = refuse;
  });
  return { write, refuse: () => rejectWrite(new Error("refused")) };
}

describe("a refused look change is told in the language the pane speaks now", () => {
  it("speaks the newer language when the pane switched while the write was pending", async () => {
    const report = vi.fn();
    const start = startRefused();
    const accountWrite = {
      apply: vi.fn(() => start.write),
      captureOwner: () => () => true,
    };
    const { result, rerender } = renderHook(
      ({ language }: { language: string }) => useFaceSettings({ accountWrite }, () => language, report),
      { initialProps: { language: "en" } },
    );
    act(() => result.current.set("mono"));
    await vi.waitFor(() => expect(accountWrite.apply).toHaveBeenCalledWith("mono"));
    rerender({ language: "de" });
    await act(async () => {
      start.refuse();
    });
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("de");
  });

  it("keeps the language it started in when nothing switched", async () => {
    const report = vi.fn();
    const start = startRefused();
    const accountWrite = {
      apply: vi.fn(() => start.write),
      captureOwner: () => () => true,
    };
    const { result } = renderHook(() => useFaceSettings({ accountWrite }, () => "en", report));
    act(() => result.current.set("mono"));
    await vi.waitFor(() => expect(accountWrite.apply).toHaveBeenCalledWith("mono"));
    await act(async () => {
      start.refuse();
    });
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("en");
  });
});
