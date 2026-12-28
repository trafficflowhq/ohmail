/** @vitest-environment jsdom */
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { InvitationLetterCard, type InvitationLetterProps } from "../../src/reader/InvitationLetterCard.js";

const mocks = vi.hoisted(() => {
  const echo = Object.assign((key: string) => key, { rich: vi.fn((key: string) => key), has: () => true });
  const view = {
    text: echo,
    cancelled: true,
    record: null,
    current: false,
    target: null,
    letterAnswer: null,
    replacedBy: null,
    when: "Tuesday",
    dateBlock: () => null,
  };
  const reply = vi.fn();
  return { echo, view, reply };
});

vi.mock("../../src/frame/commands.js", async (load) => ({
  ...(await load<typeof import("../../src/frame/commands.js")>()),
  useFrame: () => ({ host: { wires: { calendar: {} } } }),
  useCalendarInvitation: () => ({}),
}));
vi.mock("../../src/text/index.js", async (load) => ({
  ...(await load<typeof import("../../src/text/index.js")>()),
  useText: () => mocks.echo,
}));
vi.mock("../../src/reader/invitation-letter-view.js", async (load) => ({
  ...(await load<typeof import("../../src/reader/invitation-letter-view.js")>()),
  useLetterView: () => mocks.view,
}));
vi.mock("../../src/invitations/EventAnswers.js", async (load) => ({
  ...(await load<typeof import("../../src/invitations/EventAnswers.js")>()),
  useInvitationAnswer: () => ({}),
}));
vi.mock("../../src/reader/invitation-letter-ways.js", async (load) => ({
  ...(await load<typeof import("../../src/reader/invitation-letter-ways.js")>()),
  useLetterWays: () => ({}),
}));
vi.mock("../../src/reader/invitation-letter-acts.js", async (load) => ({
  ...(await load<typeof import("../../src/reader/invitation-letter-acts.js")>()),
  useLetterRemoval: () => ({}),
}));
vi.mock("../../src/reader/use-invitation-filing.js", async (load) => ({
  ...(await load<typeof import("../../src/reader/use-invitation-filing.js")>()),
  useInvitationFiling: () => ({ canFile: true, waiting: false }),
}));

let target: HTMLElement | null = null;

afterEach(() => {
  cleanup();
  target?.remove();
  target = null;
  mocks.reply.mockClear();
});

function renderCard() {
  target = document.createElement("div");
  document.body.append(target);
  const props = {
    message: {} as EngineMessage,
    invitation: { method: "request", answer: null, answeredAt: null } as unknown as NonNullable<
      EngineMessage["invitation"]
    >,
    title: "Review",
    when: "Tuesday",
    place: null,
    from: null,
    start: null,
    end: null,
    repeat: null,
    copyable: true,
    reply: mocks.reply as unknown as InvitationLetterProps["reply"],
    compactTarget: target,
  };
  return render(<InvitationLetterCard {...props} />);
}

it("says cancelled once in the compact card and keeps it out of the reading that already holds the name", () => {
  renderCard();
  const box = target as HTMLElement;
  expect(within(box).getAllByRole("group", { name: "cancelled" }).length).toBe(1);
  expect(box.textContent).toContain("cancelled");
  const said = within(box).getByText("cancelled");
  expect(said.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(within(box).getByText("Review").closest('[aria-hidden="true"]')).toBeNull();
});

it("keeps the full card's cancelled word readable", () => {
  const { container } = renderCard();
  expect(within(container).getByText("cancelled").closest('[aria-hidden="true"]')).toBeNull();
});
