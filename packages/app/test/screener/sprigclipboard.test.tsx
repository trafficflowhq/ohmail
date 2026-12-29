/** @vitest-environment jsdom */
/**
 * Copy address on a waiting sender's card: a refused write keeps the card open and says so; a retry that lands
 * closes the card once.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import type { ScreenerView } from "@ohmail/app-logic/screener";
import { Card } from "../../src/screener/sender/Card.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { ScreenerAboveContext, type ScreenerAboveValue } from "../../src/screener/contract.js";
import { TextProvider } from "../../src/text/index.js";
import { NONE } from "../../src/host/index.js";
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import { BESIDE, modelOf, sender, WORDS } from "./screener-world.js";

const REFUSAL = "The address could not be copied. Try again.";

const anchorButton = document.createElement("button");
document.body.append(anchorButton);
afterEach(() => {
  cleanup();
  anchorButton.remove();
});

describe("the waiting card keeps open when the copy is refused", () => {
  it("holds the card and the sentence through a refusal, closes once the retry lands", async () => {
    let settle: (ok: boolean) => void = () => {};
    const copy = vi.fn(() => new Promise<boolean>((resolve) => (settle = resolve)));
    const show = vi.fn();
    const anchor = { current: anchorButton } as unknown as RefObject<Element | null>;
    const view = {
      shown: "card",
      segment: "waiting",
      scopeOf: () => "sender",
      show,
    } as unknown as ScreenerView;
    const frame = {
      api: { host: { features: { places: { write: NONE, address: NONE }, reader: { copy } } } },
    } as unknown as FrameInner;
    Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
    render(
      <FrameContext.Provider value={frame}>
        <ScreenerAboveContext.Provider
          value={{ model: modelOf({ flushes: 0 }), beside: BESIDE } as unknown as ScreenerAboveValue}
        >
          <TextProvider locale="en" messages={{ ...WORDS.en, ...readerEn }} timeZone="UTC">
            <Card view={view} sender={sender("first", "First sender")} anchor={anchor} choosing={false} />
          </TextProvider>
        </ScreenerAboveContext.Provider>
      </FrameContext.Provider>,
    );
    const press = () => fireEvent.click(screen.getByRole("button", { name: "Copy address" }));

    act(() => {
      press();
      press();
    });
    expect(copy, "a repeat while the same text is pending starts nothing").toHaveBeenCalledTimes(1);
    expect(copy.mock.calls[0][0]).toBe("first@first.example");
    expect(show, "the card stays open until the write's word").not.toHaveBeenCalled();
    await act(async () => {
      settle(false);
    });
    expect(screen.getByText(REFUSAL), "a refused copy says so").toBeTruthy();
    expect(show, "a refused copy leaves the card open").not.toHaveBeenCalled();

    act(() => {
      press();
    });
    await act(async () => {
      settle(true);
    });
    expect(screen.queryByText(REFUSAL), "the retry clears the sentence").toBeNull();
    expect(show, "a landing copy closes the card once").toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(null);
  });
});
