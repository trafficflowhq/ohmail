/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CalendarEventRecord } from "@ohmail/wire";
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

const letter = (id: string, method: "REQUEST" | "CANCEL", sequence: number, mailboxId = "inbox-one") => ({
  id,
  mailboxId,
  invitation: { uid: "meeting-one", organizer: "host@host.example", method, recurrenceId: "", sequence },
});

/** A plain letter linked from an Outlook meeting: it carries no invitation of its own. */
const plain = (id: string): Card => ({ id, mailboxId: "inbox-one", invitation: null });

/** The record the linked card shows for the source letter: a confirmed meeting, nothing cancelled. */
const confirmed = (asked: NonNullable<Card["invitation"]>): CalendarEventRecord =>
  ({ uid: asked.uid, sequence: asked.sequence, status: "confirmed" }) as CalendarEventRecord;

type Props = Parameters<typeof useStanding>[0];

const card = (message: Card, invitation: Card["invitation"], record: CalendarEventRecord): Props =>
  ({ message, invitation, linkedRecord: record, repeat: null, listed: false, copyable: true }) as Props;

/** The linked card: a plain message with the card's invitation; the linked record and record argument agree. */
const asked = letter("source", "REQUEST", 1).invitation;
const held = confirmed(asked);
const linked = () => ({ props: card(plain("plain-letter"), asked, held), record: held });

it("shows the cancellation a linked card's revision names", () => {
  const mailbox = world.make();
  mailbox.state.letters = [letter("later", "CANCEL", 2)];
  world.held.mirror = mailbox.mirror;

  const { props, record } = linked();
  const mounted = renderHook(() => useStanding(props, record, null));
  expect(mounted.result.current.cancelled).toBe(true);
  expect(mounted.result.current.cancelledBy).toBe("later");
  expect(mounted.result.current.replacedBy).toBe(null);
  mounted.unmount();
});

it("shows the newer request a linked card's revision names", () => {
  const mailbox = world.make();
  mailbox.state.letters = [letter("later", "REQUEST", 2)];
  world.held.mirror = mailbox.mirror;

  const { props, record } = linked();
  const mounted = renderHook(() => useStanding(props, record, null));
  expect(mounted.result.current.cancelled).toBe(false);
  expect(mounted.result.current.replacedBy).toBe("later");
  mounted.unmount();
});

it("keeps a revision from another mailbox out of a linked card", () => {
  const mailbox = world.make();
  mailbox.state.letters = [letter("elsewhere", "CANCEL", 2, "inbox-two")];
  world.held.mirror = mailbox.mirror;

  const { props, record } = linked();
  const mounted = renderHook(() => useStanding(props, record, null));
  expect(mounted.result.current.cancelled).toBe(false);
  expect(mounted.result.current.cancelledBy).toBe(null);
  expect(mounted.result.current.replacedBy).toBe(null);
  mounted.unmount();
});
