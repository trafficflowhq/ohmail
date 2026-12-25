/** @vitest-environment jsdom */
/**
 * A failed copy belongs to the card it happened on: after the refusal on the first person, the next person's card
 * opens clean, and only a press there brings the same localized sentence back with a copy of that person's own
 * address.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { ContactDetails, type ContactOf } from "../../src/reader/contact/Contact.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { NO_ENGINE, fakeHost } from "../support/fake-host.js";
import calmailDe from "../../messages/calmail.de.json" with { type: "json" };
import calmailEn from "../../messages/calmail.en.json" with { type: "json" };
import frameDe from "../../messages/frame.de.json" with { type: "json" };
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import readerDe from "../../messages/reader.de.json" with { type: "json" };
import readerEn from "../../messages/reader.en.json" with { type: "json" };

vi.mock("../../src/calmail/contact.js", () => ({
  ContactEvents: () => null,
  ContactNewEvent: () => null,
}));

const WORDS: Record<"en" | "de", Messages> = {
  en: { ...readerEn, ...calmailEn, ...frameEn },
  de: { ...readerDe, ...calmailDe, ...frameDe },
};
const CARD_LABEL = { en: "Options for", de: "Optionen für" };
const COPY_LABEL = { en: "Copy address", de: "Adresse kopieren" };
const REFUSAL = {
  en: "The address could not be copied. Try again.",
  de: "Die Adresse konnte nicht kopiert werden. Versuche es erneut.",
};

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

function person(name: string, address: string, slot: string): ContactOf {
  return { name, address, slot, anchor };
}

function draw(
  locale: "en" | "de",
  who: ContactOf | null,
  press: () => void,
  copy: (t: string) => Promise<boolean>,
) {
  return (
    <FrameContext.Provider value={frame}>
      <TextProvider locale={locale} messages={WORDS[locale]} timeZone="UTC">
        <ContactDetails person={who} onClose={press} clipboard={copy} />
      </TextProvider>
    </FrameContext.Provider>
  );
}

describe("a failed copy leaves with the card it happened on", () => {
  for (const locale of ["en", "de"] as const) {
    it(`opens the next person clean and refuses only their own copy (${locale})`, async () => {
      const clipboard = vi.fn(async () => false);
      const onClose = vi.fn();
      const card = (who: string) => screen.getByRole("dialog", { name: `${CARD_LABEL[locale]} ${who}` });
      const view = render(draw(locale, person("birch", "birch@probe.test", "first"), onClose, clipboard));
      act(() => {
        fireEvent.click(within(card("birch")).getByRole("button", { name: COPY_LABEL[locale] }));
      });
      await vi.waitFor(() => {
        expect(within(card("birch")).getByText(REFUSAL[locale])).toBeTruthy();
      });
      expect(card("birch"), "the refusal keeps the card open").toBeTruthy();
      view.rerender(draw(locale, null, onClose, clipboard));
      view.rerender(draw(locale, person("cedar", "cedar@probe.test", "second"), onClose, clipboard));
      expect(within(card("cedar")).getByRole("button", { name: COPY_LABEL[locale] })).toBeTruthy();
      expect(screen.queryByText(REFUSAL[locale]), "the next card opens clean").toBeNull();
      act(() => {
        fireEvent.click(within(card("cedar")).getByRole("button", { name: COPY_LABEL[locale] }));
      });
      await vi.waitFor(() => {
        expect(within(card("cedar")).getByText(REFUSAL[locale])).toBeTruthy();
      });
      expect(clipboard, "a copy of the second person's own address").toHaveBeenCalledTimes(2);
      expect(clipboard).toHaveBeenLastCalledWith("cedar@probe.test");
    });
  }
});
