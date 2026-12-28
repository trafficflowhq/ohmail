/** @vitest-environment jsdom */
/**
 * A sender whose name holds nothing a reader can see — only an invisible mark — is a nameless sender after all:
 * the card's heading and its dialog label fall back to the decoded address, not to the empty-looking name.
 */
import { cleanup, render, screen } from "@testing-library/react";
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

const WORDS_EN: Messages = { ...readerEn, ...calmailEn, ...frameEn };
const WORDS_DE: Messages = { ...readerDe, ...calmailDe, ...frameDe };

const host = fakeHost({ engine: NO_ENGINE, service: "self", scope: "local" }).host;
const frame = { api: { host, commands: {} } } as unknown as FrameInner;

const address = ["box", "xn--mller-kva.example"].join("@");
const decoded = ["box", "müller.example"].join("@");
/** A name that is a single zero-width space: it passes trim and shows nothing at all. */
const INVISIBLE_NAME = String.fromCharCode(0x200b);

let anchor: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  anchor = document.createElement("button");
  document.body.append(anchor);
});
afterEach(() => {
  cleanup();
  anchor.remove();
});

function draw(locale: "en" | "de", name: string) {
  return render(
    <FrameContext.Provider value={frame}>
      <TextProvider locale={locale} messages={locale === "en" ? WORDS_EN : WORDS_DE} timeZone="UTC">
        <ContactDetails
          person={
            {
              name,
              address,
              displayName: name === address ? null : name,
              slot: "first",
              anchor,
            } satisfies ContactOf
          }
          onClose={() => {}}
          clipboard="none"
        />
      </TextProvider>
    </FrameContext.Provider>,
  );
}

describe("a sender name that draws nothing", () => {
  it("falls back to the decoded address in the heading and the English dialog name", () => {
    const view = draw("en", INVISIBLE_NAME);
    expect(view.container.querySelector(".oh-contactcard-name")?.textContent).toBe(decoded);
    expect(screen.getByRole("dialog", { name: `Options for ${decoded}` })).toBeTruthy();
  });

  it("does the same in German", () => {
    const view = draw("de", INVISIBLE_NAME);
    expect(view.container.querySelector(".oh-contactcard-name")?.textContent).toBe(decoded);
    expect(screen.getByRole("dialog", { name: `Optionen für ${decoded}` })).toBeTruthy();
  });

  it("keeps a name a reader can see", () => {
    const view = draw("en", "Mira");
    expect(view.container.querySelector(".oh-contactcard-name")?.textContent).toBe("Mira");
    expect(screen.getByRole("dialog", { name: "Options for Mira" })).toBeTruthy();
  });
});
