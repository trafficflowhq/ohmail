/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QuestionBeforeAct } from "@ohmail/ui/calendar";

afterEach(cleanup);

const at = { x: 400, y: 300 };

describe("the digits on the scope choices", () => {
  it("the run-by-key choices tell the screen reader their key; one without a press does not", () => {
    const one = vi.fn(),
      all = vi.fn();
    render(
      <QuestionBeforeAct
        open
        onClose={() => {}}
        anchor={at}
        question="Move to Wed 11 Nov, 18:30"
        scopes={[
          { id: "this", label: "This event", keyHint: "1", onPress: one },
          { id: "following", label: "This and following", keyHint: "2" },
          { id: "all", label: "All events", keyHint: "3", onPress: all },
        ]}
        cancel="Cancel"
      />,
    );
    expect(screen.getByRole("menuitem", { name: "This event" }).getAttribute("aria-keyshortcuts")).toBe("1");
    expect(
      screen.getByRole("menuitem", { name: "This and following" }).getAttribute("aria-keyshortcuts"),
    ).toBeNull();
    expect(screen.getByRole("menuitem", { name: "All events" }).getAttribute("aria-keyshortcuts")).toBe("3");
  });
});
