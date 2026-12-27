/** @vitest-environment jsdom */
/**
 * With one letter left at 240 per minute the estimate rounds to zero seconds and printed “0:00” while the
 * pull was still running. A positive wait must show at least 0:01, while zero or negative stays 0:00 and
 * larger estimates keep the nearest-second rounding.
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

function propsWith(remaining: number, rate: number, etaMs: number) {
  const say = vi.fn((key: string) => key);
  const props = {
    run: {
      acts: { away: vi.fn() },
      about: { pull: { whole: true, screened: 1, history: 1, pulled: 2 } },
      pull: { remaining, rate, etaMs, reconnecting: false },
    },
    say,
  } as unknown as ComponentProps<typeof Pull>;
  return { props, say };
}

afterEach(() => {
  cleanup();
});

describe("the wait shown for the last letter of the first import", () => {
  it("one letter left at 240 per minute shows a full second, not zero", () => {
    const { props, say } = propsWith(1, 240, 250);
    render(<Pull {...props} />);
    expect(say).toHaveBeenCalledWith("onboarding.etaLeft", { eta: "0:01" });
  });

  it("a longer estimate keeps the nearest-second rounding", () => {
    const { props, say } = propsWith(301, 300, 60200);
    render(<Pull {...props} />);
    expect(say).toHaveBeenCalledWith("onboarding.etaLeft", { eta: "1:00" });
  });
});
