/** @vitest-environment jsdom */
/** The choose step shows the mailbox's own id on the press, and a domain the person can read on the label. */
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/mailboxes/first-run/parts.js", () => ({
  StepForm: ({ children }: { children?: ReactNode }) => <>{children}</>,
  leadOf: () => undefined,
  Next: () => null,
}));
vi.mock("@ohmail/ui/base", () => ({
  Page: ({ material }: { material?: ReactNode }) => <>{material}</>,
  Sentence: () => null,
  Button: ({ onPress, children }: { onPress?: () => void; children?: ReactNode }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));

import { Choose } from "../../../src/mailboxes/first-run/Opening.js";

const at = "@";
/** The same local part twice, so only the domain half differs. */
const local = "someone";
const echo = vi.fn();
const choose = vi.fn();
const say = vi.fn(() => "word");
const run = {
  rows: [
    { id: "a", address: [local, "xn--bcher-kva.example"].join(at) },
    { id: "b", address: [local, "plain.example"].join(at) },
  ],
  acts: { away: echo, choose },
};
const props = { run, say } as unknown as ComponentProps<typeof Choose>;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the choose step's buttons", () => {
  it("the encoded domain reads as the domain the person would write", () => {
    render(<Choose {...props} />);
    const buttons = screen.getAllByRole("button");
    expect(buttons[0].textContent).toBe([local, "bücher.example"].join(at));
    expect(buttons[1].textContent).toBe([local, "plain.example"].join(at));
  });

  it("the press still carries the mailbox's own id, unchanged", () => {
    render(<Choose {...props} />);
    screen.getAllByRole("button")[0].click();
    expect(choose).toHaveBeenCalledTimes(1);
    expect(choose).toHaveBeenCalledWith("a");
  });
});
