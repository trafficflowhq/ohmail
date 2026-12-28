/** @vitest-environment jsdom */
/**
 * A phone unfolds while a native sheet mounts: native acquired a half-open vertical hinge as the
 * listener registered, and no second event arrived. The provider must publish that snapshot —
 * one pane laid across the crease was the bug — and every later event's fold-presence is read
 * when the event lands, not when the provider mounted.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { FoldFeature } from "../src/ui/posture/derive";

const win = vi.hoisted(() => ({ width: 650, height: 820, scale: 2, fontScale: 1 }));
const state = vi.hoisted(() => ({
  folds: [] as FoldFeature[],
  hasFold: false,
  listeners: [] as ((payload: { folds: FoldFeature[] }) => void)[],
  removals: 0,
}));

vi.mock("react-native", async () => {
  const { rnDom } = await import("./_rendered-dom");
  return {
    ...rnDom,
    useWindowDimensions: () => ({ ...win }),
    Dimensions: { get: () => ({ width: win.width, height: win.height }) },
  };
});
vi.mock("react-native-safe-area-context", async () => ({ SafeAreaInsetsContext: (await import("react")).createContext(null) }));
vi.mock("../src/engine/engine-log", () => ({ logPostureDerived: () => undefined, logTextScaleRefresh: () => undefined }));
vi.mock("../src/ui/posture/posture-native", () => ({
  nativePosture: () => ({
    getFolds: () => state.folds,
    getHasFold: () => state.hasFold,
    getLaunchOverride: () => null,
    addListener: (_event: string, listener: (payload: { folds: FoldFeature[] }) => void) => {
      state.listeners.push(listener);
      /* The device acquired the half-open hinge at the moment of registration. */
      state.folds = [{ bounds: { x: 325, y: 0, w: 0, h: 820 }, state: "half", orientation: "vertical", occlusion: "none" }];
      state.hasFold = true;
      return {
        remove: () => {
          state.removals += 1;
          const at = state.listeners.indexOf(listener);
          if (at >= 0) state.listeners.splice(at, 1);
        },
      };
    },
  }),
}));

const { PostureProvider, usePosture } = await import("../src/ui/posture");

const render = () => renderHook(usePosture, { wrapper: PostureProvider });

beforeEach(() => {
  state.folds = [];
  state.hasFold = false;
  state.removals = 0;
});

describe("a hinge acquired as the listener registers", () => {
  it("publishes the snapshot without waiting for a second event", () => {
    const { result, unmount } = render();
    expect(result.current).toMatchObject({ fold: "half", panes: 2, hasFold: true, hinge: { x: 325, y: 0, w: 0, h: 820 } });
    unmount();
  });

  it("closing leaves the hardware fold named and removes the subscription once", () => {
    const { result, unmount } = render();
    act(() => {
      state.folds = [];
      state.listeners[state.listeners.length - 1]?.({ folds: [] });
    });
    expect(result.current).toMatchObject({ fold: "none", panes: 1, hasFold: true });
    unmount();
    expect(state.removals, "the subscription removed once").toBe(1);
  });
});