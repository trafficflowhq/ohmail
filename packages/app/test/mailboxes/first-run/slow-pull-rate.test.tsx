/** @vitest-environment jsdom */
/**
 * ONE LETTER IN FOUR MINUTES SHOWED “12:00 left” ALONGSIDE “0 a minute”: the rate is rounded to a whole number,
 * so a real slow rate (a quarter letter per minute) disappears. A positive rate below half a letter per minute
 * must still show, rounded to two decimal places; bigger rates keep the whole-number rounding.
 */
import { cleanup, render } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Pull } from "../../../src/mailboxes/first-run/Pull.js";

vi.mock("../../../src/mailboxes/first-run/parts.js", () => ({
  StepForm: ({ children }: { readonly children: ReactNode }) => <>{children}</>,
  stepTop: () => ({}),
}));
vi.mock("../../../src/text/index.js", () => ({ useLocale: () => "en" }));
vi.mock("@ohmail/ui/base", () => ({
  Page: ({ children }: { readonly children: ReactNode }) => <>{children}</>,
  Sentence: ({ children }: { readonly children: ReactNode }) => <>{children}</>,
  Tag: ({ children }: { readonly children: ReactNode }) => <>{children}</>,
  Button: () => null,
  Counters: () => null,
}));

function propsWith(rate: number, etaMs: number) {
  const say = vi.fn((key: string) => key);
  const props = {
    run: {
      acts: { away: vi.fn() },
      about: { pull: { whole: true, screened: 1, history: 1, pulled: 2 } },
      pull: { remaining: 3, rate, etaMs, reconnecting: false },
    },
    say,
  } as unknown as ComponentProps<typeof Pull>;
  return { props, say };
}

afterEach(() => {
  cleanup();
});

describe("the import rate shown while the first mailbox grows", () => {
  it("a slow rate below half a letter per minute still shows as a small number", () => {
    const { props, say } = propsWith(0.25, 720000);
    render(<Pull {...props} />);
    expect(say).toHaveBeenCalledWith("onboarding.etaRate", { rate: 0.25 });
    expect(say).toHaveBeenCalledWith("onboarding.etaLeft", { eta: "12:00" });
  });

  it("a rate of half a letter per minute or more keeps the whole-number rounding", () => {
    const { props, say } = propsWith(2.6, 69231);
    render(<Pull {...props} />);
    expect(say).toHaveBeenCalledWith("onboarding.etaRate", { rate: 3 });
  });
});
