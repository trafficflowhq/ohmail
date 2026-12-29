/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FaceEdits } from "../../src/settings/general/boot-face.js";
import { useFaceSettings } from "../../src/settings/browser/face-settings.js";

const themeState = vi.hoisted(() => ({
  face: "paper" as "paper" | "mono",
  accountFace: "paper" as "paper" | "mono",
  setFace: vi.fn(),
  adoptAccountFace: vi.fn(),
}));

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
    face: themeState.face,
    resolved: themeState.face,
    facePreference: null,
    accountFace: themeState.accountFace,
    deviceFaceExplicit: false,
    palette: null,
    setPalette: vi.fn(),
    monoFollows: false,
    layoutEnabled: false,
    setFace: themeState.setFace,
    adoptAccountFace: themeState.adoptAccountFace,
  }),
}));

afterEach(cleanup);

describe("the look scope stays busy when the pane returns to General during a save", () => {
  it("stays busy across panes, and Pin waits for the write to land", async () => {
    let settleWrite: (face: "mono") => void = () => undefined;
    const accountWrite = {
      apply: vi.fn(
        () =>
          new Promise<"mono">((settle) => {
            settleWrite = settle;
          }),
      ),
      captureOwner: () => () => true,
    };
    const edits: FaceEdits = {
      pending: null,
      chosen: null,
      confirmed: null,
      pin: null,
      pinExplicit: false,
    };
    const mount = () => renderHook(() => useFaceSettings({ accountWrite, edits }, () => "failed", vi.fn()));

    const first = mount();
    await act(async () => {
      first.result.current.set("mono");
    });
    const work = edits.pending;
    expect(work).not.toBeNull();
    first.unmount();
    themeState.setFace.mockClear();
    themeState.face = "mono";
    themeState.accountFace = "mono";

    const second = mount();
    expect(second.result.current.scope?.busy).toBe(true);
    act(() => second.result.current.scope?.pin?.());
    expect(themeState.setFace).not.toHaveBeenCalled();

    await act(async () => {
      settleWrite("mono");
      await work;
    });
    await vi.waitFor(() => expect(second.result.current.scope?.busy).toBe(false));
    act(() => second.result.current.scope?.pin?.());
    expect(themeState.setFace).toHaveBeenCalledTimes(1);
    expect(themeState.setFace).toHaveBeenCalledWith("mono", true);
  });
});
