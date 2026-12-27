/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useStanding } from "../../src/reader/invitation-standing.js";

type Card = {
  id: string;
  mailboxId: string;
  invitation: {
    uid: string;
    organizer: string;
    method: "REQUEST" | "CANCEL";
    recurrenceId: string;
    sequence: number;
  } | null;
};

const world = vi.hoisted(() => {
  const make = () => {
    const state = { stamp: 7, letters: [] as Card[] };
    const list = vi.fn(() => state.letters);
    return {
      state,
      list,
      mirror: { stampOf: (kind: string) => (kind === "message" ? state.stamp : 0), list },
    };
  };
  return { make, held: { mirror: null as ReturnType<typeof make>["mirror"] | null } };
});

vi.mock("@ohmail/app-logic/reading", () => ({ usePresentedMirror: () => world.held.mirror }));
vi.mock("../../src/calendar/use-event-letters.js", () => ({ useLetterWay: () => () => undefined }));
vi.mock("../../src/calendar/EventActionQuestion.js", () => ({ repeatLine: () => null }));
vi.mock("../../src/text/index.js", () => ({ useLocale: () => "en", useText: () => () => "" }));

afterEach(cleanup);

const letter = (id: string, method: "REQUEST" | "CANCEL", sequence: number): Card => ({
  id,
  mailboxId: "inbox-one",
  invitation: { uid: "meeting-one", organizer: "host@host.example", method, recurrenceId: "", sequence },
});

type Props = Parameters<typeof useStanding>[0];

const card = (message: Card): Props =>
  ({ message, invitation: message.invitation, repeat: null, listed: false, copyable: true }) as Props;

/** Two cards of one conversation, mounted together so they share the mirror the shell handed. */
const pair = (left: Card, right: Card) =>
  renderHook(
    ({ a, b }) => ({ a: useStanding(card(a), undefined, null), b: useStanding(card(b), undefined, null) }),
    { initialProps: { a: left, b: right } },
  );

it("reads the mailbox once for every card of one conversation", () => {
  const first = world.make();
  const older = letter("a", "REQUEST", 1);
  const newer = letter("b", "REQUEST", 2);
  first.state.letters = [older, newer];
  world.held.mirror = first.mirror;

  const mounted = pair(older, newer);
  expect(mounted.result.current.a.replacedBy).toBe("b");
  expect(mounted.result.current.b.replacedBy).toBe(null);
  expect(first.list).toHaveBeenCalledTimes(1);
  mounted.unmount();
});

it("reads again when the mailbox moves on, and reads the next mirror once too", () => {
  const first = world.make();
  const next = world.make();
  const older = letter("a", "REQUEST", 1);
  const later = letter("b", "REQUEST", 2);
  first.state.letters = [older, later];
  world.held.mirror = first.mirror;

  const mounted = pair(older, later);
  expect(mounted.result.current.a.replacedBy).toBe("b");

  first.state.letters = [older, later, letter("c", "CANCEL", 3)];
  first.state.stamp = 8;
  mounted.rerender({ a: older, b: later });
  expect(mounted.result.current.a.cancelled).toBe(true);
  expect(mounted.result.current.a.cancelledBy).toBe("c");
  expect(mounted.result.current.b.cancelled).toBe(true);
  expect(mounted.result.current.b.cancelledBy).toBe("c");
  expect(first.list).toHaveBeenCalledTimes(2);

  next.state.stamp = 8;
  next.state.letters = [older];
  world.held.mirror = next.mirror;
  mounted.rerender({ a: older, b: later });
  expect(mounted.result.current.a.cancelled).toBe(false);
  expect(mounted.result.current.a.replacedBy).toBe(null);
  expect(next.list).toHaveBeenCalledTimes(1);
  mounted.unmount();
});
