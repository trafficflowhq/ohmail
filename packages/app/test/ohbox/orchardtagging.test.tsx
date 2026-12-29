/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useLetterTagOffers } from "../../src/reader/use-letter-tag-offers.js";

/** The offers the hook last fed to the palette, captured through the mocked frame commands. */
const captured = vi.hoisted(() => ({
  offers: null as { id: string; disabled: boolean; run: () => void }[] | null,
}));

vi.mock("../../src/frame/commands.js", () => ({
  usePaletteOffers: (_scope: string, offers: unknown) => {
    captured.offers = offers as { id: string; disabled: boolean; run: () => void }[];
  },
}));

vi.mock("../../src/tags/preference.js", () => ({
  useTagsPreference: () => ({ enabled: true }),
}));

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string, vars?: { name: string }) => (vars ? `${key} ${vars.name}` : key),
}));

const tags = [{ id: "travel", name: "Travel" }];
const letter = { id: "letter-a", labels: [] } as unknown as EngineMessage;

function offersWith(pickedCount: number) {
  const toggle = vi.fn();
  renderHook(() => useLetterTagOffers(tags, letter, toggle, pickedCount));
  return { toggle, offer: captured.offers!.find((o) => o.id === "mail.tag.travel")! };
}

describe("the palette tag command against an Ohbox selection", () => {
  it("stays disabled while letters are picked, so its run cannot tag the open letter instead", () => {
    const { toggle, offer } = offersWith(2);
    offer.run();
    expect([offer.disabled, toggle.mock.calls]).toEqual([true, []]);
  });

  it("tags the open letter alone when nothing is picked", () => {
    const { toggle, offer } = offersWith(0);
    expect(offer.disabled).toBe(false);
    offer.run();
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(toggle.mock.calls[0]).toEqual(["letter-a", "travel", true]);
  });
});
