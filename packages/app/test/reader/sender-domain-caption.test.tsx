/** @vitest-environment jsdom */
/**
 * The place menu shows the sender as a person reads it: the encoded domain decoded, the local part kept.
 * A long address still shortens, but on the readable spelling, and the tooltip and the menu's address
 * carry the whole readable address.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { TextProvider } from "../../src/text/index.js";
import { usePlaceMenu } from "../../src/reader/actions/PlaceMenu.js";
import screenerEn from "../../messages/screener.en.json" with { type: "json" };
import screenerDe from "../../messages/screener.de.json" with { type: "json" };

vi.mock("../../src/reader/contact/route-sender.js", () => ({
  ROUTE_PLACES: [],
  SPAM_KEY: "x",
  useSenderRoute: () => ({ can: () => true, placeOf: () => null }),
}));

const frame = {
  api: { host: {}, commands: {}, route: { place: "ohbox" } },
} as unknown as FrameInner;

function draw(locale: "en" | "de", address: string) {
  const sender = { id: "letter", from: { address } } as unknown as EngineMessage;
  return renderHook(() => usePlaceMenu(sender, () => {}, true), {
    wrapper: ({ children }) => (
      <FrameContext.Provider value={frame}>
        <TextProvider locale={locale} messages={locale === "en" ? screenerEn : screenerDe} timeZone="UTC">
          {children}
        </TextProvider>
      </FrameContext.Provider>
    ),
  });
}

afterEach(cleanup);

describe("the sender in the place menu", () => {
  it.each(["en", "de"] as const)("says the sender readably in %s", (locale) => {
    const { result, unmount } = draw(locale, "abcdefghijklmn@xn--bcher-kva.test");
    const { trigger, menu } = result.current!;
    expect(trigger.name).toContain("abcdefghijklmn@bücher.test");
    expect(trigger.tooltip).toContain("abcdefghijklmn@bücher.test");
    expect(menu.heading).toContain("abcdefghijklmn@bücher.test");
    expect(menu.card).toContain("abcdefghijklmn@bücher.test");
    expect(menu.address).toBe("abcdefghijklmn@bücher.test");
    unmount();
  });

  it("still shortens a long address, and shows the whole in the tooltip and the address", () => {
    const { result, unmount } = draw("en", "abcdefghijklmnopqrstuvwxyz@example.test");
    const { trigger, menu } = result.current!;
    expect(menu.heading).toContain("abcdefghijklmnop…@example.test");
    expect(trigger.tooltip).toContain("abcdefghijklmnopqrstuvwxyz@example.test");
    expect(menu.address).toBe("abcdefghijklmnopqrstuvwxyz@example.test");
    unmount();
  });
});
