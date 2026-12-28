/** @vitest-environment jsdom */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { stepTop } from "../../../src/mailboxes/first-run/parts.js";

vi.mock("@ohmail/ui/base", () => ({
  StepDots: ({ label }: { label: string }) => <>{label}</>,
  Button: () => null,
  Menu: () => null,
  MenuItem: () => null,
  Dialog: () => null,
}));

type Run = Parameters<typeof stepTop>[0];
type Say = Parameters<typeof stepTop>[1];

const run = (step: string, path: readonly string[], add: boolean, completed: string | null): Run =>
  ({
    add,
    cursor: { step, path, back: undefined },
    writes: { busy: false },
    facts: { account: { onboardingCompletedAt: completed } },
  }) as unknown as Run;

const say = vi.fn((key: string) => key);
const phrase = (key: string): string => `onboarding.${key}`;

describe("the mailbox phase counts only the screens of its own phase", () => {
  it("a mailbox added later says one screen while it is on the phase's own screen", () => {
    say.mockClear();
    const path = ["mailbox", "elsewhere", "consent", "pull", "summary"] as const;
    const later = (step: string): string => {
      renderToStaticMarkup(
        <>{stepTop(run(step, path, true, "2026-11-01T00:00:00Z"), say as unknown as Say).aside}</>,
      );
      return say.mock.calls.at(-1)![0] as string;
    };

    expect(later("elsewhere")).toBe(phrase("railSaid"));
    expect(say).toHaveBeenLastCalledWith(phrase("railSaid"), {
      n: 1,
      total: 2,
      phase: phrase("rail_mailbox"),
    });

    say.mockClear();
    expect(later("consent")).toBe(phrase("railSaid"));
    expect(say).toHaveBeenLastCalledWith(phrase("railSaid"), {
      n: 2,
      total: 2,
      phase: phrase("rail_organize"),
    });
  });

  it("a whole first run still says how many screens the phase holds", () => {
    say.mockClear();
    const path = ["welcome", "mailbox", "elsewhere", "consent", "ai", "pull", "summary", "pair"] as const;
    renderToStaticMarkup(<>{stepTop(run("consent", path, false, null), say as unknown as Say).aside}</>);
    expect(say).toHaveBeenCalledWith(phrase("railSaidSub"), {
      n: 3,
      total: 5,
      phase: phrase("rail_organize"),
      screen: 2,
      screens: 3,
    });
  });
});
