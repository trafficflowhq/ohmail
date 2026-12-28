/** @vitest-environment jsdom */
/**
 * A long local part whose visible prefix ends with a decomposed é: the shortening must keep the whole
 * grapheme, combining mark included, so the pill shows the same spelling as the menu does.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { TextProvider } from "../../src/text/index.js";
import { usePlaceMenu } from "../../src/reader/actions/PlaceMenu.js";
import screenerEn from "../../messages/screener.en.json" with { type: "json" };

vi.mock("../../src/reader/contact/route-sender.js", () => ({
  ROUTE_PLACES: [],
  SPAM_KEY: "x",
  useSenderRoute: () => ({ can: () => true, placeOf: () => null }),
}));

const frame = {
  api: { host: {}, commands: {}, route: { place: "ohbox" } },
} as unknown as FrameInner;

function draw(address: string) {
  const sender = { id: "letter", from: { address } } as unknown as EngineMessage;
  return renderHook(() => usePlaceMenu(sender, () => {}, true), {
    wrapper: ({ children }) => (
      <FrameContext.Provider value={frame}>
        <TextProvider locale="en" messages={screenerEn} timeZone="UTC">
          {children}
        </TextProvider>
      </FrameContext.Provider>
    ),
  });
}

afterEach(cleanup);

describe("the accent at the end of a shortened address", () => {
  it("keeps the combining mark with the letter it belongs to", () => {
    const whole = "abcdefghijklmnoe\u0301longname@example.test";
    const { result, unmount } = draw(whole);
    const { trigger, menu } = result.current!;
    expect(trigger.name).toContain("abcdefghijklmnoe\u0301…@example.test");
    expect(menu.heading).toContain("abcdefghijklmnoe\u0301…@example.test");
    expect(menu.address).toBe(whole);
    unmount();
  });

  it("shortens a plain long address the same as before", () => {
    const { result, unmount } = draw("abcdefghijklmnopqrstuvwxyz@example.test");
    const { menu } = result.current!;
    expect(menu.heading).toContain("abcdefghijklmnop…@example.test");
    unmount();
  });
});
