/** @vitest-environment jsdom */
/**
 * A seed review whose read failed takes the keys off the body: its "Try again" press holds them and a single Escape
 * answers "Not now". A read still loading keeps whatever held the keys, and one that came holds them on no press.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KeyboardEventHandler, ReactNode } from "react";
import type { PaneProps } from "../../../src/frame/contract.js";
import { firstRunStage } from "../../../src/mailboxes/first-run/stage.js";
import type { FirstRunSlots } from "../../../src/mailboxes/first-run/slots.js";

const world = vi.hoisted(() => ({
  later: vi.fn(),
  review: { filter: "", phase: { at: "loading" } as { at: string } },
}));

vi.mock("@ohmail/ui/base", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/ui/base")>()),
  Page: ({
    children,
    acts,
    onKeyDown,
  }: {
    children?: ReactNode;
    acts?: ReactNode;
    onKeyDown?: KeyboardEventHandler<HTMLElement>;
  }) => (
    <main onKeyDown={onKeyDown}>
      {children}
      <div className="oh-page-acts">{acts}</div>
    </main>
  ),
}));
vi.mock("@ohmail/app-logic/mailboxes/first-run/seed-offer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/mailboxes/first-run/seed-offer")>()),
  useSeedOfferHere: () => ({ owed: true, later: world.later, reopened: false, fresh: false }),
}));
vi.mock("@ohmail/app-logic/mailboxes/first-run/use-seed-review", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/mailboxes/first-run/use-seed-review")>()),
  useSeedReviewHere: () => world.review,
}));
vi.mock("../../../src/frame/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/frame/index.js")>()),
  useFrame: () => ({ host: { wires: { seedReview: {} } } }),
}));
vi.mock("../../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/text/index.js")>()),
  useTextLookup: () => (namespace: string) => (key: string) => namespace + "." + key,
}));

const Body = firstRunStage({} as FirstRunSlots).Body;
const props = { route: { stage: null } } as unknown as PaneProps;

function press(): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>(".oh-page-acts button");
  if (found === null) throw new Error("the review draws no press");
  return found;
}

describe("the review whose read failed", () => {
  afterEach(() => {
    cleanup();
    world.later.mockClear();
    world.review.phase = { at: "loading" };
  });

  it("takes the keys once the read has failed, and one Escape answers Not now", () => {
    const { rerender } = render(<Body {...props} />);
    world.review.phase = { at: "unavailable", said: null };
    rerender(<Body {...props} />);
    const button = press();
    expect(button.textContent).toBe("mailboxes.tryAgain");
    expect(document.activeElement).toBe(button);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(world.later).toHaveBeenCalledTimes(1);
  });

  it("a review that came gives the keys to no press: Enter confirms nobody", () => {
    const { rerender } = render(<Body {...props} />);
    const review = { candidates: [{ address: "lee@kiln.example", name: null, messages: 2 }], excluded: [] };
    Object.assign(world.review, { phase: { at: "ready", review }, checked: new Set(["lee@kiln.example"]) });
    rerender(<Body {...props} />);
    expect(press().textContent).toBe("seed.confirm");
    expect(document.activeElement?.closest("button")).toBeNull();
  });

  it("keeps the press that already holds the keys and answers nothing more", () => {
    world.review.phase = { at: "unavailable", said: null };
    const { rerender } = render(<Body {...props} />);
    const button = press();
    rerender(<Body {...props} />);
    expect(document.activeElement).toBe(button);
    expect(world.later).not.toHaveBeenCalled();
  });

  it("leaves the keys on a control outside the review", () => {
    world.review.phase = { at: "unavailable", said: null };
    const outside = document.body.appendChild(document.createElement("button"));
    try {
      const { rerender } = render(<Body {...props} />);
      outside.focus();
      rerender(<Body {...props} />);
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });
});
