// @vitest-environment jsdom
/**
 * A SHIFT-CLICK ON A ROW'S CIRCLE RUNS FROM THE OPEN LETTER while nothing is picked, in every list that draws circles,
 * as Shift+arrow does; with a pick, from the last row picked. It used to pick the clicked row alone.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import type { EngineMessage } from "@ohmail/wire";
import { Frame } from "../../src/frame/Frame.js";
import { TextProvider } from "../../src/text/index.js";
import action from "../../messages/action.en.json" with { type: "json" };
import { LIST_WORDS, listFrame } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
  HTMLElement.prototype.scrollTo ??= () => undefined;
});
afterEach(() => {
  cleanup();
  forgetQuick();
});

const IDS = ["plans", "date", "order", "kiln"];

function visit(path: string, state?: "reply_later") {
  const letters = ["Glaze plans", "Market date", "Glaze order", "Kiln hours"].map((subject, index) => {
    const id = IDS[index]!;
    const date = new Date(Date.UTC(2026, 10, 10 - index)).toISOString();
    return letter(id, {
      subject,
      date,
      arrivedAt: date,
      unread: false,
      labels: ["art"],
      triage: state ? { messageId: id, state, setAt: date, updatedAt: date, bubbleUpAt: null } : null,
    } as Partial<EngineMessage>);
  });
  const first = letters[0]!;
  const world = listFrame({
    first: `#/${path}/m/plans`,
    letters,
    more: {
      "tag:art": { id: "art", accountId: first.accountId, name: "Art", hue: "moss", createdAt: first.date },
      "rule:studio": {
        id: "studio",
        kind: "sender",
        match: first.from.address,
        destination: "INBOX",
        priority: 0,
        provenance: "manual",
        enabled: true,
        stats: { hits: 0, lastHitAt: null, demotions: 0 },
        createdAt: first.date,
        updatedAt: first.date,
      },
    },
  });
  render(
    <TextProvider locale="en" timeZone="Europe/Zurich" messages={{ ...LIST_WORDS, ...action }}>
      <Frame host={world.host} />
    </TextProvider>,
  );
}

const circleOf = (id: string) =>
  document
    .querySelector(`.oh-row[data-id="${id}"]`)!
    .closest(".oh-row-slot")!
    .querySelector<HTMLButtonElement>(".oh-selection-circle")!;
const picked = () =>
  IDS.filter(
    (id) => document.querySelector(`.oh-row[data-id="${id}"]`) && circleOf(id).ariaPressed === "true",
  );

it.each([
  ["ohbox", undefined],
  ["triage", "reply_later"],
  ["tag/art", undefined],
  ["history", undefined],
] as const)(
  "in %s, Shift-click on a circle picks from the open letter, then from the last pick",
  (path, state) => {
    visit(path, state);
    expect(picked()).toEqual([]);
    fireEvent.click(circleOf("order"), { shiftKey: true });
    expect(picked()).toEqual(["plans", "date", "order"]);
    fireEvent.click(circleOf("plans"));
    fireEvent.click(circleOf("date"));
    fireEvent.click(circleOf("order"));
    expect(picked()).toEqual([]);
    fireEvent.click(circleOf("date"));
    fireEvent.click(circleOf("kiln"), { shiftKey: true });
    expect(picked()).toEqual(["date", "order", "kiln"]);
  },
);
