/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LetterControl, LetterProps } from "../../src/reader/index.js";
import type { HeldParts } from "../../src/screener/index.js";
import { BESIDE, modelOf, mountPlace, sender } from "./screener-world.js";

/**
 * A held letter carries the reading controls the body handed over into the shared ways of seeing a letter,
 * whole sentences and all: a screen reader hears what each way does, not only its short label.
 */

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

const layout = "Show this message with the sender's own formatting";
const colours = "Show this message in its original colours";
const reading = () => screen.getByRole("region", { name: "Reading" });

function lettersWith(controls: readonly LetterControl[]): HeldParts {
  function Body({ onControls }: LetterProps) {
    useEffect(() => {
      onControls(controls);
    }, [onControls]);
    return null;
  }
  return {
    body: Body,
    files: "none",
    look: "none",
    pictures: {
      proxyFor: () => (url: string) => url,
      consented: () => false,
      consent: () => {},
      auto: true,
      loadPixels: false,
      resolvedFor: () => new Map(),
      needRemote: () => {},
    },
  };
}

const mount = (controls: readonly LetterControl[]) =>
  mountPlace(modelOf({ flushes: 0 }, { waiting: [sender("studio", "Studio")], waitingCount: 1 }), {
    beside: { ...BESIDE, letters: lettersWith(controls) },
  });

describe("a held letter's reading controls", () => {
  it.each([
    ["design", { id: "design", label: "Show original", title: layout }, "Show original", layout],
    ["adapt", { id: "adapt", label: "Original", title: colours }, "Original", colours],
  ])("the %s way says its whole sentence, not only its short label", (_id, control, name, sentence) => {
    const onPress = vi.fn();
    mount([{ ...control, onPress }]);
    const way = within(reading()).getByRole("button", { name, description: sentence });
    fireEvent.click(way);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("a way with no sentence of its own keeps no description and answers only its own press", () => {
    const onDesign = vi.fn();
    const onPictures = vi.fn();
    mount([
      { id: "design", label: "Show original", title: layout, onPress: onDesign },
      { id: "pictures", label: "Show images", onPress: onPictures },
    ]);
    const pictures = within(reading()).getByRole("button", { name: "Show images" });
    expect(pictures.getAttribute("aria-describedby")).toBeNull();
    fireEvent.click(pictures);
    expect(onPictures).toHaveBeenCalledTimes(1);
    expect(onDesign).not.toHaveBeenCalled();
  });
});
