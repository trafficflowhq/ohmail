/** @vitest-environment jsdom */
/**
 * An invisible or empty display name must never leave the tag or the Later row wordless: both name the
 * sender by their address, with the domain in readable form.
 */
import type { ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { proposalDetails } from "../../src/calendar/proposal-card.js";
import { AnswerLaterGroup } from "../../src/agenda/AnswerLaterGroup.js";

const go = vi.hoisted(() => vi.fn());

const OAK_ADDRESS = ["oak", "xn--bcher-kva.example"].join("@");
const READABLE = "oak@bücher.example";
const ZERO_WIDTH = "\u200b";

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/frame/commands.js", () => ({ useFrame: () => ({ commands: { go } }) }));
vi.mock("@ohmail/app-logic/piles", () => ({
  useGroundPiles: () => ({ replyLater: [{ messageId: "oak" }] }),
  usePileCount: () => 1,
}));
vi.mock("@ohmail/app-logic/reading", () => ({
  usePresentedMirror: () => ({}),
  usePresented: () => ({
    get: (kind: string, id: string) =>
      kind === "message" && id === "oak"
        ? { id, from: { name: ZERO_WIDTH, address: OAK_ADDRESS }, subject: "Oak letter", unread: false }
        : undefined,
  }),
}));
vi.mock("@ohmail/app-logic/session/day-clock", () => ({
  useDayClock: () => new Date("2026-01-03T12:00:00Z"),
}));
vi.mock("@ohmail/app-logic/text/format", () => ({ displayTime: () => "10:00" }));
vi.mock("@ohmail/ui/mail", () => ({
  GroupHeading: ({ children }: { children: ReactNode }) => <>{children}</>,
  Row: ({ who }: { who: string }) => <span>{who}</span>,
  ActionPanel: () => null,
}));

afterEach(() => {
  cleanup();
});

function tagText(name: string | undefined): string {
  const actions = {
    start: () => {},
    proposal: {
      card: () => ({
        outgoing: null,
        incoming: {
          id: "one",
          from: { name, address: OAK_ADDRESS },
          invitation: { proposal: {} },
        },
      }),
      shortWhen: () => "14:00",
      when: () => "",
      baseOf: () => null,
      open: () => {},
      canKeep: false,
      currentTime: () => "13:00",
      keep: () => {},
    },
  } as unknown as Parameters<typeof proposalDetails>[0];
  const t = ((key: string, values?: Record<string, string>) =>
    key === "proposal.incoming" ? `${values?.name} proposes ${values?.when}` : key) as unknown as Parameters<
    typeof proposalDetails
  >[5];
  const { tags } = proposalDetails(actions, { id: "one" } as never, [], "2026-12-26", false, t);
  return tags[0]?.text ?? "";
}

function rowText(): string {
  const { container } = render(<AnswerLaterGroup zone="UTC" />);
  return container.textContent ?? "";
}

it("names an invisible name by the readable address in tag and row", () => {
  expect(tagText(ZERO_WIDTH)).toBe(`${READABLE} proposes 14:00`);
  expect(rowText()).toContain(READABLE);
});

it("names an empty name the same way in the tag", () => {
  expect(tagText("")).toBe(`${READABLE} proposes 14:00`);
});

it("keeps the first word and a family-first name whole", () => {
  expect(tagText(" Pine North ")).toBe("Pine proposes 14:00");
  expect(tagText("North， Pine")).toBe("North， Pine proposes 14:00");
});
