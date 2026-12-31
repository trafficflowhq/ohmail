import { expect, it, vi } from "vitest";
import type { FoldFeature } from "../src/ui/posture/derive";
const text = vi.hoisted(() => ({ scale: 1 }));
vi.mock("react-native", () => ({
  Keyboard: {}, Platform: { OS: "android" }, PixelRatio: { getFontScale: () => text.scale },
}));

import { pageKeyboardHeight, watchFolds } from "../src/shell/glass-facts";

it("includes the Android navigation inset only while the keyboard is up", () => {
  expect(pageKeyboardHeight("android", 280, 24)).toBe(304);
  expect(pageKeyboardHeight("android", 0, 24)).toBe(0);
  expect(pageKeyboardHeight("ios", 280, 34)).toBe(280);
});

it.each([
  [0.8, 340],
  [1, 289],
  [1.6, 180.625],
  [3.5, 144.5],
])("tells an iPhone's page the keys' height in its own pixels at text size %f", (scale, height) => {
  text.scale = scale;
  expect(pageKeyboardHeight("ios", 289, 34)).toBe(height);
  expect(pageKeyboardHeight("android", 289, 0)).toBe(289);
  text.scale = 1;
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
