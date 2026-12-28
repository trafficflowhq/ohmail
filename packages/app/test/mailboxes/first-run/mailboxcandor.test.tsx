/** @vitest-environment jsdom */
/**
 * A FAILED FIRST-RUN ROW IS NOT CALLED CONNECTED: the mailbox step's row list tags a row "connected" whenever it is
 * not an outage, so a storage error at first start reads as a healthy mailbox. The row's own failure reading
 * (`hasMailboxFailure`) suppresses the tag the same way an unreachable one does.
 */
import { cleanup, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { hasMailboxFailure } from "@ohmail/app-logic/mail-state/mail-state";
import { MailboxStep } from "../../../src/mailboxes/first-run/MailboxStep.js";

const say = (key: string): string => key;

function stepPropsOf(row: Record<string, unknown>): ComponentProps<typeof MailboxStep> {
  return {
    refreshing: false,
    run: {
      mailbox: row,
      facts: { mailbox: row },
      rows: [row],
      cursor: { step: "mailbox", path: ["mailbox"] },
      add: false,
      writes: { busy: false },
      acts: {},
      confirm: null,
    },
    say,
  } as unknown as ComponentProps<typeof MailboxStep>;
}

function rowOf(failed: boolean): Record<string, unknown> {
  return {
    id: "a",
    address: "box",
    organizerRole: "organizer",
    unreachable: false,
    failed,
  };
}

afterEach(cleanup);

describe("the mailbox step's row tag for a failed row", () => {
  it("a row carrying a failure is listed by its address, with no connected tag", () => {
    const failed = hasMailboxFailure({ status: "error", unreachableSince: null });
    expect(failed).toBe(true);
    render(<MailboxStep {...stepPropsOf(rowOf(failed))} />);
    expect(document.body.textContent).toContain("box");
    expect(document.body.textContent).not.toContain("onboarding.connectedTag");
  });

  it("rerendered without the failure, the same row shows the connected tag once", () => {
    const failed = hasMailboxFailure({ status: "error", unreachableSince: null });
    const { rerender } = render(<MailboxStep {...stepPropsOf(rowOf(failed))} />);
    expect(document.body.textContent).not.toContain("onboarding.connectedTag");
    rerender(<MailboxStep {...stepPropsOf(rowOf(false))} />);
    const said = document.body.textContent?.split("onboarding.connectedTag").length ?? 0;
    expect(said - 1).toBe(1);
  });
});
