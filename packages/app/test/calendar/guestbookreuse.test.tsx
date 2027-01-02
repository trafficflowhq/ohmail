/* THE OPEN PICKER'S BOOK IS BUILT ONCE: each keystroke re-runs the match, not a walk over the
   messages; the book rebuilds only when a stamp moves or the minute turns. */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { EventForm } from "@ohmail/ui/calendar";
import { useEditorRows } from "../../src/calendar/use-editor-rows.js";
import { startDraft } from "../../src/calendar/event-draft.js";
import type { OhmailEngine } from "@ohmail/client-engine";
import type { CalendarInvitee } from "@ohmail/wire";

const world = vi.hoisted(() => {
  const now = Date.now();
  const stamps = { message: 1, draft: 1 };
  const walks = { message: 0 };
  const letter = {
    id: "m1",
    mailboxId: "one",
    folder: "INBOX",
    date: new Date(now).toISOString(),
    authVerdict: "pass",
    from: { name: "Anna", address: "anna@example.test" },
  };
  const reader: ReturnType<OhmailEngine["read"]> = {
    get: <T,>(type: string, id: string) =>
      type === "message" && id === letter.id ? (letter as T) : undefined,
    entries: <T,>(type: string) =>
      type === "message" ? [{ id: letter.id, entity: letter as T, seq: 1 }] : [],
    list: <T,>(type: string) => {
      if (type !== "message") return [];
      walks.message += 1;
      return [letter as T];
    },
    version: () => stamps.message + stamps.draft,
    stampOf: (type) => (type === "draft" || type === "message" ? stamps[type] : 0),
    stampExcept: (ignore) =>
      Math.max(ignore.includes("message") ? 0 : stamps.message, ignore.includes("draft") ? 0 : stamps.draft),
  };
  const own: readonly string[] = [];
  return { now, stamps, walks, letter, reader, own };
});
vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useLocale: () => "en",
  useText: () => (key: string) => key,
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ plan: { device: "desktop" }, host: { engine: { read: () => world.reader } } }),
}));
vi.mock("../../src/frame/room.js", () => ({ useOwnAddresses: () => world.own }));

const guest: CalendarInvitee = { address: "vera@example.test", name: null, role: "required", answer: "none" };

function Harness() {
  const rows = useEditorRows({ ...startDraft("2027-01-04", 540), invitees: [guest] }, vi.fn(), {
    canInvite: true,
    canAddAlert: false,
    canAddSecondAlert: false,
    showCall: false,
  });
  const props: ComponentProps<typeof EventForm> = { rows: rows.beforePlace };
  return (
    <>
      <EventForm {...props} />
      {rows.menu}
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  world.walks.message = 0;
  world.stamps.message = 1;
  world.stamps.draft = 1;
});

it("answers each keystroke from the one built book", () => {
  const view = render(<Harness />);
  fireEvent.click(view.getByRole("button", { name: "edit.addInvitees" }));
  const box = view.getByRole("textbox", { name: "edit.inviteeAddress" });
  fireEvent.change(box, { target: { value: "A" } });
  expect(view.getByRole("menuitem", { name: /Anna/ })).toBeTruthy();
  fireEvent.change(box, { target: { value: "An" } });
  expect(view.getByRole("menuitem", { name: /Anna/ })).toBeTruthy();
  expect(world.walks.message).toBe(1);
  fireEvent.change(box, { target: { value: "Z" } });
  expect(view.getByText("edit.noInviteesFound")).toBeTruthy();
  expect(world.walks.message).toBe(1);
});

it("walks again only when a stamp moves", () => {
  vi.spyOn(Date, "now").mockReturnValue(world.now);
  const view = render(<Harness />);
  fireEvent.click(view.getByRole("button", { name: "edit.addInvitees" }));
  world.letter.from = { name: "Zoe", address: "zoe@example.test" };
  world.stamps.message += 1;
  const box = view.getByRole("textbox", { name: "edit.inviteeAddress" });
  fireEvent.change(box, { target: { value: "Zo" } });
  expect(view.getByRole("menuitem", { name: /Zoe/ })).toBeTruthy();
  expect(world.walks.message).toBe(2);
  world.stamps.draft += 1;
  fireEvent.change(box, { target: { value: "Zoe" } });
  expect(world.walks.message).toBe(3);
});
