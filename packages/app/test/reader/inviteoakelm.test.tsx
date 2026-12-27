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

const decomposed = `Bu\u0308ro`;
const calendars = [
  { id: "a", connectionId: "x", name: "B\u00FCro" },
  { id: "b", connectionId: "y", name: decomposed },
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

it("reads the two spellings of one name as one name and names each connection", () => {
  slot(vi.fn());
  const trigger = screen.getByRole("button", { name: "B\u00FCro" });
  expect(trigger.getAttribute("aria-description")).toBe("Oak");
  fireEvent.click(trigger);
  expect(screen.getByRole("menuitemradio", { name: "B\u00FCro · Oak" })).toBeDefined();
  expect(screen.getByRole("menuitemradio", { name: "Bu\u0308ro · Elm" })).toBeDefined();
});

it("keeps the one name as it is and chooses by id", () => {
  const choose = vi.fn();
  slot(choose);
  fireEvent.click(screen.getByRole("button", { name: "B\u00FCro" }));
  expect(screen.getByRole("menuitemradio", { name: "Home" })).toBeDefined();
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Bu\u0308ro · Elm" }));
  expect(choose).toHaveBeenCalledTimes(1);
  expect(choose).toHaveBeenCalledWith("b");
});
