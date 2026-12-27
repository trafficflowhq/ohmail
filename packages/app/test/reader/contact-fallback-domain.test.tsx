/** @vitest-environment jsdom */
/**
 * A nameless sender in an encoded domain: the card's heading and its dialog label must read the decoded
 * address, never the raw A-label. A sender with a name of their own keeps that name verbatim.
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

describe("a nameless sender in an encoded domain", () => {
  it("names the dialog and heading with the decoded address in English", () => {
    const view = draw("en", address);
    expect(screen.getByRole("dialog", { name: `Options for ${decoded}` })).toBeTruthy();
    expect(view.container.querySelector(".oh-contactcard-name")?.textContent).toBe(decoded);
    expect(view.container.querySelector(".oh-contactcard-address")?.textContent).toBe(decoded);
  });

  it("names the dialog and heading with the decoded address in German", () => {
    const view = draw("de", address);
    expect(screen.getByRole("dialog", { name: `Optionen für ${decoded}` })).toBeTruthy();
    expect(view.container.querySelector(".oh-contactcard-name")?.textContent).toBe(decoded);
    expect(view.container.querySelector(".oh-contactcard-address")?.textContent).toBe(decoded);
  });

  it("keeps a real name as the heading and shows the decoded address beneath", () => {
    const view = draw("en", "Mira");
    expect(view.container.querySelector(".oh-contactcard-name")?.textContent).toBe("Mira");
    expect(view.container.querySelector(".oh-contactcard-address")?.textContent).toBe(decoded);
  });
});
