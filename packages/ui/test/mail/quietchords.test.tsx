/** @vitest-environment jsdom */
/**
 * A verb or button the browser itself turns off must not advertise its key: aria-keyshortcuts goes with
 * the state, so a blocked action is never offered as a working shortcut.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/base/Primitives/Button.js";
import { ActionPanel } from "../../src/mail/Reading/ActionPanel.js";

afterEach(cleanup);

describe("a blocked control keeps no advertised key", () => {
  it("a disabled verb and a disabled button carry no aria-keyshortcuts", () => {
    render(
      <>
        <ActionPanel
          label="Actions"
          items={[
            { id: "move", label: "Move to", shortcut: "m", keyHint: "m", menuOpen: false, disabled: true },
          ]}
        />
        <Button disabled shortcut="t" keyHint="t">
          Today
        </Button>
      </>,
    );
    const move = screen.getByRole("button", { name: "Move to" }) as HTMLButtonElement;
    const today = screen.getByRole("button", { name: "Today" }) as HTMLButtonElement;
    expect(move.disabled).toBe(true);
    expect(today.disabled).toBe(true);
    expect(move.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(today.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(move.hasAttribute("data-shortcut-hint"), "its tip names no key").toBe(false);
    expect(today.hasAttribute("data-shortcut-hint")).toBe(false);
  });

  it("once enabled, both say their key again", () => {
    const { rerender } = render(
      <>
        <ActionPanel
          label="Actions"
          items={[
            { id: "move", label: "Move to", shortcut: "m", keyHint: "m", menuOpen: false, disabled: true },
          ]}
        />
        <Button disabled shortcut="t" keyHint="t">
          Today
        </Button>
      </>,
    );
    rerender(
      <>
        <ActionPanel
          label="Actions"
          items={[
            { id: "move", label: "Move to", shortcut: "m", keyHint: "m", menuOpen: false, disabled: false },
          ]}
        />
        <Button shortcut="t">Today</Button>
      </>,
    );
    const move = screen.getByRole("button", { name: "Move to" });
    const today = screen.getByRole("button", { name: "Today" });
    expect(move.getAttribute("aria-keyshortcuts")).toBe("m");
    expect(move.getAttribute("aria-haspopup")).toBe("menu");
    expect(today.getAttribute("aria-keyshortcuts")).toBe("t");
  });
});
