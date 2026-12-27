/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi, type ComponentProps } from "vitest";
import { PendingInvitationControls } from "../../src/reader/InvitationLetterCard.js";

const mocks = vi.hoisted(() => ({
  keyEcho: (key: string) => key,
  folderOpen: vi.fn(),
  go: vi.fn(),
  useCalendarLetter: vi.fn(),
}));

vi.mock("../../src/calendar/use-event-letters.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/use-event-letters.js")>();
  return { ...real, useCalendarLetter: mocks.useCalendarLetter };
});
vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  return {
    ...real,
    useFrame: (() => ({
      host: { wires: { calendar: "none" } },
      commands: { go: mocks.go },
    })) as unknown as typeof real.useFrame,
  };
});
vi.mock("../../src/text/index.js", async (load) => {
  const real = await load<typeof import("../../src/text/index.js")>();
  return { ...real, useText: () => mocks.keyEcho };
});
vi.mock("@ohmail/app-logic/reader/doors", async (load) => {
  const real = await load<typeof import("@ohmail/app-logic/reader/doors")>();
  return { ...real, useDoors: () => ({}) };
});
vi.mock("../../src/invitations/EventAnswers.js", async (load) => {
  const real = await load<typeof import("../../src/invitations/EventAnswers.js")>();
  return {
    ...real,
    useInvitationAnswer: (() => ({})) as unknown as typeof real.useInvitationAnswer,
  };
});
vi.mock("../../src/reader/invitation-letter-view.js", async (load) => {
  const real = await load<typeof import("../../src/reader/invitation-letter-view.js")>();
  return {
    ...real,
    useLetterView: (() => ({
      text: mocks.keyEcho,
      letterAnswer: null,
    })) as unknown as typeof real.useLetterView,
  };
});
vi.mock("../../src/reader/use-invitation-filing.js", async (load) => {
  const real = await load<typeof import("../../src/reader/use-invitation-filing.js")>();
  return { ...real, useInvitationFiling: (() => ({})) as unknown as typeof real.useInvitationFiling };
});
vi.mock("../../src/reader/invitation-letter-ways.js", async (load) => {
  const real = await load<typeof import("../../src/reader/invitation-letter-ways.js")>();
  return { ...real, useLetterWays: (() => ({})) as unknown as typeof real.useLetterWays };
});
vi.mock("../../src/reader/invitation-letter-acts.js", async (load) => {
  const real = await load<typeof import("../../src/reader/invitation-letter-acts.js")>();
  return { ...real, useLetterRemoval: (() => ({})) as unknown as typeof real.useLetterRemoval };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderControls() {
  const invitation = {
    message: { id: "i", mailboxId: "b", folder: "Work", subject: "Invite" },
    invitation: {},
  } as unknown as ComponentProps<typeof PendingInvitationControls>["invitation"];
  return render(
    <PendingInvitationControls
      invitation={invitation}
      render={({ rows }) => <button onClick={rows.at(-1)?.link?.onPress}>Open</button>}
    />,
  );
}

it("opens the letter through the calendar way back when there is one", () => {
  mocks.useCalendarLetter.mockReturnValue({ subject: "Invite", open: mocks.folderOpen });
  renderControls();
  fireEvent.click(screen.getByText("Open"));
  expect(mocks.useCalendarLetter).toHaveBeenCalledWith("i", "b");
  expect(mocks.folderOpen).toHaveBeenCalledTimes(1);
  expect(mocks.go).not.toHaveBeenCalled();
});

it("falls back to the plain box when no way back is available", () => {
  mocks.useCalendarLetter.mockReturnValue(undefined);
  renderControls();
  fireEvent.click(screen.getByText("Open"));
  expect(mocks.go).toHaveBeenCalledTimes(1);
  expect(mocks.go).toHaveBeenCalledWith({ place: "ohbox", open: "i" });
});
