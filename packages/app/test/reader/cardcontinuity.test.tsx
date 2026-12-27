/** @vitest-environment jsdom */
/**
 * A card that refreshes with equivalent props is the same open card: a failed copy stays announced across the
 * refresh, and only a genuinely different person (a changed address) opens clean.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { ContactDetails, type ContactOf } from "../../src/reader/contact/Contact.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { NO_ENGINE, fakeHost } from "../support/fake-host.js";
import calmailEn from "../../messages/calmail.en.json" with { type: "json" };
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import readerEn from "../../messages/reader.en.json" with { type: "json" };

vi.mock("../../src/calmail/contact.js", () => ({
  ContactEvents: () => null,
  ContactNewEvent: () => null,
}));

const WORDS: Messages = { ...readerEn, ...calmailEn, ...frameEn };
const CARD_LABEL = "Options for";
const COPY_LABEL = "Copy address";
const REFUSAL = "The address could not be copied. Try again.";

const host = fakeHost({ engine: NO_ENGINE, service: "self", scope: "local" }).host;
const frame = { api: { host, commands: {} } } as unknown as FrameInner;
const anchor = document.createElement("button");
document.body.append(anchor);

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  anchor.remove();
});

const who: ContactOf = {
  name: "birch",
  address: "birch@probe.test",
  slot: "first",
  anchor,
  messageId: "letter-one@probe.test",
  cardId: "card-one",
};

function draw(person: ContactOf | null, press: () => void, copy: (t: string) => Promise<boolean>) {
  return (
    <FrameContext.Provider value={frame}>
      <TextProvider locale="en" messages={WORDS} timeZone="UTC">
        <ContactDetails person={person} onClose={press} clipboard={copy} />
      </TextProvider>
    </FrameContext.Provider>
  );
}

function refuseCopy(clipboard: (t: string) => Promise<boolean>) {
  const card = screen.getByRole("dialog", { name: `${CARD_LABEL} birch` });
  act(() => {
    fireEvent.click(within(card).getByRole("button", { name: COPY_LABEL }));
  });
}

describe("a failed copy survives a refresh of the same open card", () => {
  it("keeps the refusal and does not copy again when equivalent props arrive", async () => {
    const clipboard = vi.fn(async () => false);
    const onClose = vi.fn();
    const view = render(draw(who, onClose, clipboard));
    refuseCopy(clipboard);
    await vi.waitFor(() => {
      expect(screen.getByText(REFUSAL)).toBeTruthy();
    });
    view.rerender(draw({ ...who }, onClose, clipboard));
    expect(
      screen.getByText(REFUSAL),
      "the refusal stays announced through an equivalent refresh",
    ).toBeTruthy();
    expect(clipboard, "an equivalent refresh copies nothing").toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("drops the refusal when only the address changes", async () => {
    const clipboard = vi.fn(async () => false);
    const onClose = vi.fn();
    const view = render(draw(who, onClose, clipboard));
    refuseCopy(clipboard);
    await vi.waitFor(() => {
      expect(screen.getByText(REFUSAL)).toBeTruthy();
    });
    view.rerender(draw({ ...who, address: "cedar@probe.test" }, onClose, clipboard));
    expect(screen.queryByText(REFUSAL), "a changed address opens clean").toBeNull();
    expect(onClose, "the refresh never closes the card").not.toHaveBeenCalled();
  });
});
