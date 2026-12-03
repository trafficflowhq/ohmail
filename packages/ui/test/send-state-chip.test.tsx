/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SendStateChip, UndoSend } from "@ohmail/ui/mail";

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

  it("says a send nobody can confirm in the same live status", () => {
    render(<SendStateChip state="held">Unconfirmed</SendStateChip>);
    expect(screen.getByRole("status").textContent).toBe("Unconfirmed");
    expect(screen.getByRole("status").getAttribute("data-state")).toBe("held");
  });

  it("on a message of the thread the dot stands for the sign, and the words are still the one status", () => {
    const { rerender } = render(
      <SendStateChip state="sending" dot>
        Sending…
      </SendStateChip>,
    );
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("Sending…");
    expect(screen.getByRole("status").querySelector("svg")).toBeNull();
    rerender(
      <SendStateChip state="sent" dot>
        Sent · 09:24
      </SendStateChip>,
    );
    expect(screen.getByRole("status").textContent).toBe("Sent · 09:24");
    expect(screen.getByRole("status").querySelector("svg")).toBeNull();
    // A send that did not go keeps its sign.
    rerender(
      <SendStateChip state="failed" dot>
        Not sent
      </SendStateChip>,
    );
    expect(screen.getByRole("status").querySelector("svg")).not.toBeNull();
  });
});

describe("undo beside a send inside its window", () => {
  it("is a press by its word, says its keys, and stays outside the live status", () => {
    const onPress = vi.fn();
    render(
      <>
        <SendStateChip state="sending" dot>
          Sending…
        </SendStateChip>
        <UndoSend label="Undo" left={3_200} window={5_000} shortcut="z Meta+Z" onPress={onPress} />
      </>,
    );
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo.getAttribute("aria-keyshortcuts")).toBe("z Meta+Z");
    expect(screen.getByRole("status").contains(undo)).toBe(false);
    undo.click();
    expect(onPress).toHaveBeenCalledOnce();
  });
});
