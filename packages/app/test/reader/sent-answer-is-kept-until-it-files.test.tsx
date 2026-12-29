/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { CalendarAct, EngineMessage } from "@ohmail/wire";
import { InvitationLetterCard, type InvitationLetterProps } from "../../src/reader/InvitationLetterCard.js";

const world = vi.hoisted(() => {
  const echo = Object.assign((key: string) => key, {
    rich: (key: string) => key,
    has: () => true,
  });
  const pressed: unknown[] = [];
  const state: { view: Record<string, unknown> } = { view: {} };
  return {
    echo,
    pressed,
    state,
    port: {
      press: async (act: unknown) => {
        pressed.push(act);
        return { key: "the-one" };
      },
      flush: async () => undefined,
      verdict: () => ({ kind: "taken", write: null }),
    },
  };
});

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  return {
    ...real,
    useFrame: (() => ({ host: { wires: { calendar: world.port } } })) as unknown as typeof real.useFrame,
    useCalendarInvitation: (() => ({})) as unknown as typeof real.useCalendarInvitation,
  };
});
vi.mock("../../src/text/index.js", async (load) => {
  const real = await load<typeof import("../../src/text/index.js")>();
  return { ...real, useText: () => world.echo };
});
vi.mock("../../src/reader/invitation-letter-view.js", async (load) => {
  const real = await load<typeof import("../../src/reader/invitation-letter-view.js")>();
  return {
    ...real,
    useLetterView: (() => world.state.view) as unknown as typeof real.useLetterView,
  };
});
vi.mock("../../src/invitations/EventAnswers.js", async (load) => {
  const real = await load<typeof import("../../src/invitations/EventAnswers.js")>();
  return {
    ...real,
    useInvitationAnswer: (() => ({})) as unknown as typeof real.useInvitationAnswer,
  };
});
vi.mock("../../src/reader/invitation-letter-ways.js", async (load) => {
  const real = await load<typeof import("../../src/reader/invitation-letter-ways.js")>();
  return {
    ...real,
    useLetterWays: (() => ({})) as unknown as typeof real.useLetterWays,
  };
});
vi.mock("../../src/reader/invitation-letter-acts.js", async (load) => {
  const real = await load<typeof import("../../src/reader/invitation-letter-acts.js")>();
  return {
    ...real,
    useLetterRemoval: (() => ({})) as unknown as typeof real.useLetterRemoval,
  };
});
vi.mock("@ohmail/ui/calendar", async (load) => {
  const real = await load<typeof import("@ohmail/ui/calendar")>();
  const Card = ({ title, answers, goes }: { title?: string; answers?: ReactNode; goes?: ReactNode }) => (
    <div data-testid="invitation-card">
      {title}
      {answers}
      <p>{goes}</p>
    </div>
  );
  return { ...real, InvitationCard: Card as unknown as typeof real.InvitationCard };
});

afterEach(() => {
  cleanup();
  world.pressed.length = 0;
});

/** A calm hour of a day, without writing a letter next to a digit. */
const at = (hour: number) => `2026-11-16T${String(hour).padStart(2, "0")}:00:00Z`;
const start = { kind: "instant" as const, value: at(11) };
const end = { kind: "instant" as const, value: at(12) };

function showView(over: Record<string, unknown> = {}) {
  world.state.view = {
    current: null,
    record: null,
    calendar: null,
    target: { id: "cal-one" },
    calendars: [{ id: "cal-one" }],
    cancelled: false,
    conflicts: [],
    previous: null,
    text: world.echo,
    changed: false,
    replacedBy: null,
    copy: null,
    when: "Monday",
    compactWhen: "",
    repeats: null,
    placed: null,
    alreadyOnCalendar: false,
    personal: false,
    answer: null,
    letterAnswer: null,
    mailAnswer: true,
    face: null,
    newer: null,
    dateBlock: () => "",
    ...over,
  };
}

/** A reply that leaves when the test lets it. */
function heldReply() {
  let settle: (result: { status: string }) => void = () => undefined;
  const answer = new Promise<{ status: string }>((resolve) => {
    settle = resolve;
  });
  return { reply: vi.fn(() => answer), settle };
}

const sent = vi.fn(async () => ({ status: "sent" }));

function cardProps(over: { times?: boolean; pending?: boolean; letter?: string; reply?: unknown } = {}) {
  const times = over.times ?? false;
  return {
    message: { id: over.letter ?? "letter-one" } as unknown as EngineMessage,
    invitation: {
      method: "request",
      calendarEventId: "event-one",
      answer: null,
      answeredAt: null,
    } as unknown as NonNullable<EngineMessage["invitation"]>,
    title: "Kiln check",
    when: null,
    place: null,
    from: null,
    start: times ? start : null,
    end: times ? end : null,
    repeat: null,
    copyable: true,
    filePending: over.pending ?? !times,
    reply: (over.reply ?? sent) as InvitationLetterProps["reply"],
  };
}

const draw = (over?: Parameters<typeof cardProps>[0]) => <InvitationLetterCard {...cardProps(over)} />;
const say = (answer: "answer.accepted" | "answer.declined") =>
  screen.getByRole("button", { name: answer }) as HTMLButtonElement;

type Filed = Extract<CalendarAct, { kind: "calendar_event_create" }>;
const filed = () => world.pressed[0] as Filed;

it("saves the event when the invitation's file lands after the reply", async () => {
  const late = heldReply();
  showView();
  const card = render(draw({ pending: true, reply: late.reply }));
  fireEvent.click(say("answer.accepted"));
  await act(async () => late.settle({ status: "sent" }));
  showView();
  card.rerender(draw({ times: true, pending: false, reply: late.reply }));
  await vi.waitFor(() => expect(world.pressed.length).toBe(1));
  expect(filed().kind).toBe("calendar_event_create");
  expect(filed().event.start).toEqual(start);
  expect(filed().event.end).toEqual(end);
  expect(filed().event.busy).toBe(true);
  expect(filed().calendarId).toBe("cal-one");
  expect(filed().invitationMessageId).toBe("letter-one");
  for (let step = 0; step < 10; step += 1) card.rerender(draw({ times: true, pending: false }));
  expect(world.pressed.length).toBe(1);
});

it("saves the event when the file lands before the reply", async () => {
  const late = heldReply();
  showView();
  const card = render(draw({ pending: true, reply: late.reply }));
  fireEvent.click(say("answer.accepted"));
  showView();
  card.rerender(draw({ times: true, pending: false, reply: late.reply }));
  await act(async () => late.settle({ status: "sent" }));
  await vi.waitFor(() => expect(world.pressed.length).toBe(1));
  expect(filed().kind).toBe("calendar_event_create");
  for (let step = 0; step < 10; step += 1) card.rerender(draw({ times: true, pending: false }));
  expect(world.pressed.length).toBe(1);
});

it("saves the event once when everything is already there", async () => {
  showView();
  const card = render(draw({ times: true, pending: false }));
  fireEvent.click(say("answer.accepted"));
  await vi.waitFor(() => expect(world.pressed.length).toBe(1));
  expect(filed().kind).toBe("calendar_event_create");
  for (let step = 0; step < 10; step += 1) card.rerender(draw({ times: true, pending: false }));
  expect(world.pressed.length).toBe(1);
});

it("saves what a No saves when the No follows a Yes before the file lands", async () => {
  showView();
  const card = render(draw({ pending: true }));
  fireEvent.click(say("answer.accepted"));
  await act(async () => {});
  fireEvent.click(say("answer.declined"));
  await act(async () => {});
  showView();
  card.rerender(draw({ times: true, pending: false }));
  await vi.waitFor(() => expect(world.pressed.length).toBe(1));
  expect(filed().kind).toBe("calendar_event_create");
  expect(filed().event.busy).toBe(false);
});

it("saves nothing when the card moves to another letter", async () => {
  const late = heldReply();
  showView();
  const card = render(draw({ pending: true, reply: late.reply }));
  fireEvent.click(say("answer.accepted"));
  await act(async () => late.settle({ status: "sent" }));
  showView();
  card.rerender(draw({ letter: "letter-two", times: true, pending: false, reply: late.reply }));
  await act(async () => {});
  expect(world.pressed.length).toBe(0);
});

it("saves nothing when the reply did not go out", async () => {
  showView();
  const card = render(draw({ pending: true, reply: async () => ({ status: "unverified" }) }));
  fireEvent.click(say("answer.accepted"));
  await act(async () => {});
  showView();
  card.rerender(draw({ times: true, pending: false }));
  await act(async () => {});
  expect(world.pressed.length).toBe(0);
});

it("says what it cannot save when the file holds no times", async () => {
  showView();
  const card = render(draw({ pending: true }));
  fireEvent.click(say("answer.accepted"));
  await act(async () => {});
  showView();
  card.rerender(draw({ times: false, pending: false }));
  await act(async () => {});
  expect(world.pressed.length).toBe(0);
  expect(screen.getByText("calendarRefused")).toBeTruthy();
});

it("waits for no calendar where there is none, and says it waits where the file is on its way", async () => {
  showView({ target: undefined, calendars: [] });
  const card = render(draw({ times: true, pending: false }));
  fireEvent.click(say("answer.accepted"));
  await act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(screen.queryByText("calendarPending")).toBeNull();
  expect(world.pressed.length).toBe(0);
  card.unmount();

  showView();
  render(draw({ pending: true }));
  fireEvent.click(say("answer.accepted"));
  await act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(screen.getByText("calendarPending")).toBeTruthy();
});
