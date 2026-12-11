/** @vitest-environment jsdom */
/**
 * WHAT THE GROUND HANDS ITS PLACES IS ONE VALUE WHILE IT SAYS THE SAME. The one composer's mount hands `write`'s
 * composition to every part that reads it (the Ohbox's seat, the reader's reply, the mail keys), and the Screener's
 * mount hands what stands beside its model to the rail, the badge and the notices. A redraw of the frame that
 * changes nothing either says (the window dragged to another width) hands the same composition, and no reader of it
 * is drawn again; nor does a letter opened, whose file and picture doors move (which only the held letters' parts
 * carry), hand a new value beside the Screener's model. A reply opened hands a new composition at once.
 */
import { act, cleanup, render } from "@testing-library/react";
import { memo } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Frame } from "../../src/frame/Frame.js";
import { NONE } from "../../src/host/index.js";
import { MailGround, mailPlaces, mailReader } from "../../src/mail/index.js";
import { ohboxPlace } from "../../src/ohbox/place.js";
import { useScreenerBeside } from "../../src/screener/index.js";
import { TextProvider } from "../../src/text/index.js";
import { useWritingIfMounted } from "../../src/write/above.js";
import type { Writing } from "../../src/write/index.js";
import { bodyDouble, fakeMail, letter, WORDS } from "../reader/support/mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";

const READER = mailReader({ body: bodyDouble().body, look: NONE });

let written: unknown[] = [];
let beside: unknown[] = [];
/* Held by `memo` with no props: each is drawn again only when the value it reads is a new one. */
const ReadsWriting = memo(function ReadsWriting() {
  written.push(useWritingIfMounted());
  return null;
});
const ReadsScreener = memo(function ReadsScreener() {
  beside.push(useScreenerBeside());
  return null;
});
const List = () => (
  <>
    <ReadsWriting />
    <ReadsScreener />
  </>
);

beforeEach(() => {
  written = [];
  beside = [];
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

function seat() {
  const mail = fakeMail([letter("a"), letter("b")]);
  const address = fakeAddress("#/ohbox");
  const window = fakeWindow("desktop");
  const places = mailPlaces();
  const { host } = fakeHost({
    engine: mail.engine,
    service: "self",
    scope: "acct-1",
    places: {
      ...places,
      ohbox: { ...ohboxPlace, panes: { ...ohboxPlace.panes, List } as typeof ohboxPlace.panes },
    },
    above: MailGround,
    reader: READER,
    window,
    address,
  });
  render(
    <TextProvider locale="en" messages={WORDS.en} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
  return { window, address };
}

describe("the composition `write` reads", () => {
  it("is the same value after a redraw that changes nothing it says, and a new one once a reply opens", () => {
    const { window } = seat();
    expect(written.at(-1)).toBeTruthy();
    const drawn = written.length;
    act(() => window.resize(1400));
    act(() => window.resize(1380));
    expect(written.length - drawn, "a reader of the composition drawn again").toBe(0);
    const held = written.at(-1) as Writing;
    act(() => held.openReply("a"));
    expect((written.at(-1) as Writing).replyTo, "a reply opened is said at once").toBe("a");
  });
});

describe("what stands beside the Screener's model", () => {
  it("is the same value after a redraw, and after letters open and their doors move", () => {
    const { window, address } = seat();
    expect(beside.at(-1)).toBeTruthy();
    const first = beside.at(-1);
    act(() => window.resize(1400));
    act(() => address.visit("#/ohbox/m/a"));
    act(() => address.visit("#/ohbox/m/b"));
    expect(beside.length).toBeGreaterThan(1);
    expect(new Set(beside.slice(beside.indexOf(first))).size, "a new value of the same words").toBe(1);
  });
});
