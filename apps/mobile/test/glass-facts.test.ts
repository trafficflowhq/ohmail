import { expect, it, vi } from "vitest";
import type { FoldFeature } from "../src/ui/posture/derive";
vi.mock("react-native", () => ({ Keyboard: {}, Platform: { OS: "android" } }));

import { pageInsets, pageKeyboardHeight, watchFolds } from "../src/shell/glass-facts";

/** The native half as an iPhone's answers it at a text size; Android's has no such call. */
const drawnAt = (zoom: number) => ({ pageZoom: () => zoom });

it("includes the Android navigation inset only while the keyboard is up", () => {
  expect(pageKeyboardHeight({}, "android", 280, 24)).toBe(304);
  expect(pageKeyboardHeight({}, "android", 0, 24)).toBe(0);
  expect(pageKeyboardHeight(drawnAt(1), "ios", 280, 34)).toBe(280);
  expect(pageKeyboardHeight(null, "ios", 280, 34)).toBe(280);
});

it.each([
  [0.85, 340],
  [1, 289],
  [1.6, 180.625],
  [2, 144.5],
])("tells an iPhone's page the keys' height in its own pixels when it is drawn at %f", (zoom, height) => {
  expect(pageKeyboardHeight(drawnAt(zoom), "ios", 289, 34)).toBe(height);
});

it("tells an iPhone's page its edges in the page's own pixels, and Android's as they are", () => {
  const edges = { top: 59, right: 20, bottom: 34, left: 10 };
  expect(pageInsets(drawnAt(1), edges)).toEqual({ top: 0, right: 20, bottom: 34, left: 10 });
  expect(pageInsets(drawnAt(2), edges)).toEqual({ top: 0, right: 10, bottom: 17, left: 5 });
  expect(pageInsets({}, edges)).toEqual({ top: 0, right: 20, bottom: 34, left: 10 });
});

it("publishes hinge bounds even when the fold stays half open", () => {
  const upright: FoldFeature = {
    bounds: { x: 421, y: 0, w: 0, h: 522 },
    orientation: "vertical",
    state: "half",
    occlusion: "none",
  };
  const horizontal: FoldFeature = {
    ...upright,
    bounds: { x: 0, y: 261, w: 842, h: 0 },
    orientation: "horizontal",
  };
  let update: ((event: { folds: FoldFeature[] }) => void) | undefined;
  const remove = vi.fn();
  const changed = vi.fn();
  const stop = watchFolds({
    getHasFold: () => true,
    getFolds: () => [upright],
    getLaunchOverride: () => null,
    addListener: (_event, listener) => {
      update = listener;
      return { remove };
    },
  }, changed, 24);
  expect(changed).toHaveBeenLastCalledWith({ folds: [upright], hasFold: true });
  update?.({ folds: [horizontal] });
  expect(changed).toHaveBeenLastCalledWith({
    folds: [{ ...horizontal, bounds: { ...horizontal.bounds, y: 237 } }],
    hasFold: true,
  });
  stop?.();
  expect(remove).toHaveBeenCalledOnce();
});
