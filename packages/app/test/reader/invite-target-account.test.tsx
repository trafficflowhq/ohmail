/** @vitest-environment jsdom */
import type { ComponentProps, ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

vi.mock("../../src/text/index.js", () => ({ useText: () => (_key: string) => "Calendar" }));
vi.mock("@ohmail/ui/base", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/ui/base")>();
  return {
    ...actual,
    Menu: ({ children }: { children: ReactNode }) => <>{children}</>,
  };
});

const { InvitationCalendarSlot } = await import("../../src/reader/InvitationCalendarSlot.js");

type View = ComponentProps<typeof InvitationCalendarSlot>["view"];

const calendars = [
  { id: "a", connectionId: "x", name: "Work" },
  { id: "b", connectionId: "y", name: "Work" },
  { id: "c", connectionId: "x", name: "Home" },
] as unknown as View["calendars"];

const sources = {
  tones: new Map<string, "neutral">(),
  connections: new Map([
    ["x", { label: "Oak" }],
    ["y", { label: "Elm" }],
  ]),
} as unknown as View["sources"];

function slot(choose: () => void) {
  return render(
    <InvitationCalendarSlot
      view={
        {
          target: calendars[0],
          calendars,
          choose,
          sources,
        } as unknown as View
      }
    />,
  );
}

it("tells two calendars named alike apart by their connection", () => {
  slot(vi.fn());
  const trigger = screen.getByRole("button", { name: "Work" });
  expect(trigger.getAttribute("aria-description")).toBe("Oak");
  fireEvent.click(trigger);
  const oakItem = screen.getByRole("menuitemradio", { name: /Work · Oak/ });
  const elmItem = screen.getByRole("menuitemradio", { name: /Work · Elm/ });
  expect(oakItem.textContent).toContain("Oak");
  expect(elmItem.textContent).toContain("Elm");
  expect(oakItem.getAttribute("aria-checked")).toBe("true");
  expect(elmItem.getAttribute("aria-checked")).toBe("false");
});

it("keeps the one name as it is and chooses by id", () => {
  const choose = vi.fn();
  slot(choose);
  fireEvent.click(screen.getByRole("button", { name: "Work" }));
  expect(screen.getByRole("menuitemradio", { name: "Home" })).toBeDefined();
  fireEvent.click(screen.getByRole("menuitemradio", { name: /Work · Elm/ }));
  expect(choose).toHaveBeenCalledTimes(1);
  expect(choose).toHaveBeenCalledWith("b");
});
