/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SendStateChip } from "@ohmail/ui/mail";

afterEach(cleanup);

describe("send state chip", () => {
  it.each([
    ["sending", "Sending your reply."],
    ["sent", "Sent"],
    ["queued", "Still sending."],
    ["offline", "You're offline. This message goes once you're back online."],
    ["failed", "Not sent. Sending did not work."],
  ] as const)("keeps the %s words in the live status", (state, words) => {
    render(<SendStateChip state={state}>{words}</SendStateChip>);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain(words);
    expect(status.getAttribute("data-place")).toBe("top");
  });

  it("keeps retry outside the live words", () => {
    const onPress = vi.fn();
    render(
      <SendStateChip state="failed" act={{ label: "Try again", onPress }}>
        Not sent. Sending did not work.
      </SendStateChip>,
    );
    expect(screen.getByRole("status").textContent).not.toContain("Try again");
    screen.getByRole("button", { name: "Try again" }).click();
    expect(onPress).toHaveBeenCalledOnce();
  });
});
