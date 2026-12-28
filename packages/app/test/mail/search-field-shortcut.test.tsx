/** @vitest-environment jsdom */
/**
 * WHAT THE SEARCH RAIL SAYS: the entry claims `/` only where the key leaves for Search. Where the list's own field
 * stands (the Ohbox's), the key rests there instead, so the rail must not claim it.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useModalGate } from "@ohmail/app-logic/session/modal-gate";
import type { FramePlaces, FrameStages, PlaceEntry } from "../../src/frame/contract.js";
import { Frame } from "../../src/frame/Frame.js";
import { MailGround } from "../../src/mail/index.js";
import { TextProvider } from "../../src/text/index.js";
import { fakeMail, letter, WORDS } from "../reader/support/mail.js";
import { searchPlace } from "../../src/search/place.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow, type FakeAddress } from "../support/fake-window.js";
import { QuickFind } from "../../src/place-list/QuickFind.js";

/** A wide body holding the Ohbox's own field, which `/` reaches while it stands. */
const ohbox: PlaceEntry = {
  id: "ohbox",
  body: "ohbox",
  rail: null,
  panes: {
    kind: "wide",
    Wide: () => (
      <div>
        <p>the Ohbox</p>
        <QuickFind place="ohbox" matched={1} phone={false} elsewhere={0} />
      </div>
    ),
  },
};
/** The real Search registration's rail entry, on a plain wide body. */
const search: PlaceEntry = {
  ...searchPlace,
  panes: { kind: "wide", Wide: () => <p>the search page</p> },
};
const PLACES: Partial<FramePlaces> = { ohbox, search };

function Setup() {
  useModalGate(true);
  return <p>setup</p>;
}
const STAGES: FrameStages = { firstRun: { id: "firstRun", Body: Setup } };

function mount(address: FakeAddress) {
  const { host } = fakeHost({
    window: fakeWindow("desktop"),
    engine: fakeMail([letter("m1")]).engine,
    service: "self",
    scope: "acct-1",
    places: PLACES,
    stages: STAGES,
    above: MailGround,
    address,
  });
  render(
    <TextProvider locale="en" messages={WORDS.en} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
}

const searchButton = () =>
  within(screen.getByRole("navigation", { name: "Places" })).getByRole("button", { name: /^Search/ });
/** The keys an element claims, one token each; a digit beside them is its own, not the search's. */
const claims = (el: Element) => (el.getAttribute("aria-keyshortcuts") ?? "").split(/\s+/).filter(Boolean);

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("the Search rail entry says the key only where the key leaves", () => {
  it("in the Ohbox the entry claims no key: the key puts the caret in the list's field", () => {
    const address = fakeAddress("#/ohbox");
    mount(address);
    expect(claims(searchButton())).not.toContain("/");
    fireEvent.keyDown(document.body, { key: "/" });
    expect(address.read()).toBe("#/ohbox");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Search the Ohbox" }));
  });

  it("where no list's field stands, the entry claims the key", () => {
    mount(fakeAddress("#/search"));
    expect(claims(searchButton())).toContain("/");
  });
});
