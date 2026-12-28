/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EventContextMenu } from "../../src/calendar/CalendarMenus.js";

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: {}, route: { open: null } }),
}));
vi.mock("../../src/calendar/own-addresses.js", () => ({
  useCalendarOwnAddresses: () => [],
}));
vi.mock("../../src/calendar/editable-event.js", () => ({
  editableEvent: () => null,
  removableEvent: () => null,
  eventMoveOptions: () => ({ destinations: [{}], moveRestriction: null }),
}));
vi.mock("../../src/calendar/read-card-actions.js", () => ({
  useReadCardActions: () => ({
    duplicate: null,
    mail: null,
    removal: null,
    removalQuestion: null,
    hide: null,
    retry: null,
  }),
}));
vi.mock("../../src/invitations/EventAnswers.js", () => ({
  useEventResponse: () => ({}),
}));
vi.mock("../../src/calendar/use-event-letters.js", () => ({
  useEventLetters: () => ({ links: [] }),
}));
vi.mock("../../src/calendar/event-call.js", () => ({
  useEventCall: () => null,
}));
vi.mock("../../src/calendar/DraftCalendarMenu.js", () => ({
  CalendarMenuItems: () => null,
}));
vi.mock("../../src/calendar/EventCopyMenu.js", () => ({
  EventCopyMenu: () => null,
}));
vi.mock("@ohmail/ui/base", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/ui/base")>()),
  Menu: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

function markupOfButton(text: string): HTMLButtonElement | undefined {
  const holder = document.createElement("div");
  holder.innerHTML = renderToStaticMarkup(
    <EventContextMenu
      {...({
        event: { id: "a" },
        opener: document.createElement("button"),
        port: {},
        at: document.createElement("div"),
        actions: { busy: false, question: null, proposal: { baseOf: () => null } },
        reply: {},
        zones: {},
        close: () => {},
        openEvent: () => {},
      } as unknown as Parameters<typeof EventContextMenu>[0])}
    />,
  );
  return [...holder.querySelectorAll("button")].find((b) => b.textContent === text);
}

describe("the event context menu announces the calendar choices behind move", () => {
  it("marks the move item as opening a menu", () => {
    const move = markupOfButton("actions.moveTo");
    expect(move).toBeDefined();
    expect(move?.getAttribute("role")).toBe("menuitem");
    expect(move?.getAttribute("aria-haspopup")).toBe("menu");
  });

  it("leaves the open-event item without a menu announcement", () => {
    const open = markupOfButton("openEvent");
    expect(open).toBeDefined();
    expect(open?.getAttribute("aria-haspopup")).toBeNull();
  });
});
