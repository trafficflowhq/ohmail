/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { InvitationLetterCard, type InvitationLetterProps } from "../../src/reader/InvitationLetterCard.js";

const mocks = vi.hoisted(() => {
  const rich = vi.fn((key: string, values?: Record<string, unknown>) =>
    typeof values?.title === "string" ? values.title : key,
  );
  const echo = Object.assign((key: string) => key, { rich, has: () => true });
  const view = {
    current: null,
    record: null,
    calendar: null,
    target: { id: "cal-one" },
    cancelled: false,
    conflicts: [],
    previous: null,
    text: echo,
    changed: false,
    replacedBy: null,
    copy: null,
    when: "one day",
    compactWhen: "",
    repeats: null,
    placed: null,
    alreadyOnCalendar: null,
    personal: false,
    answer: null,
    letterAnswer: null,
    mailAnswer: null,
    face: null,
    newer: null,
    dateBlock: () => "",
  };
  const reply = vi.fn(async () => ({ status: "sent" }));
  return { rich, echo, view, reply };
});

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  return {
    ...real,
    useFrame: (() => ({ host: { wires: { calendar: {} } } })) as unknown as typeof real.useFrame,
  };
});
vi.mock("../../src/text/index.js", async (load) => {
  const real = await load<typeof import("../../src/text/index.js")>();
  return { ...real, useText: () => mocks.echo };
});
vi.mock("../../src/reader/invitation-letter-view.js", async (load) => {
  const real = await load<typeof import("../../src/reader/invitation-letter-view.js")>();
  return {
    ...real,
    useLetterView: (() => mocks.view) as unknown as typeof real.useLetterView,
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
vi.mock("../../src/reader/use-invitation-filing.js", async (load) => {
  const real = await load<typeof import("../../src/reader/use-invitation-filing.js")>();
  return {
    ...real,
    useInvitationFiling: (() => ({
      canFile: true,
      waiting: false,
    })) as unknown as typeof real.useInvitationFiling,
  };
});
vi.mock("@ohmail/ui/calendar", async (load) => {
  const real = await load<typeof import("@ohmail/ui/calendar")>();
  const Card = ({ goes }: { goes?: ReactNode }) => <div data-testid="invitation-card">{goes}</div>;
  return { ...real, InvitationCard: Card as unknown as typeof real.InvitationCard };
});

afterEach(() => {
  cleanup();
  mocks.rich.mockClear();
  mocks.reply.mockClear();
});

function renderCard(title: string) {
  const props = {
    message: {} as EngineMessage,
    invitation: {
      method: "request",
      answer: null,
      answeredAt: null,
    } as unknown as NonNullable<EngineMessage["invitation"]>,
    title,
    when: "Thursday",
    place: null,
    from: null,
    start: null,
    end: null,
    repeat: null,
    copyable: true,
    reply: mocks.reply as unknown as InvitationLetterProps["reply"],
  };
  return render(<InvitationLetterCard {...props} />);
}

it("keeps the whole invitation title in the goes sentence of a request letter", () => {
  renderCard("Budget, fourth quarter");
  expect(mocks.rich).toHaveBeenCalledWith(
    "goes",
    expect.objectContaining({
      title: "Budget, fourth quarter",
      calendar: expect.any(Function),
    }),
  );
  expect(screen.getByText("Budget, fourth quarter")).toBeDefined();
});

it("keeps every part of a longer title and never replies by itself", () => {
  renderCard("Plan, Bau, Übergabe and Plan");
  expect(mocks.rich).toHaveBeenCalledWith(
    "goes",
    expect.objectContaining({
      title: "Plan, Bau, Übergabe and Plan",
      calendar: expect.any(Function),
    }),
  );
  expect(screen.getByText("Plan, Bau, Übergabe and Plan")).toBeDefined();
  expect(mocks.reply).not.toHaveBeenCalled();
});
