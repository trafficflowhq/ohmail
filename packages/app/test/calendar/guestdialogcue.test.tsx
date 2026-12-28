/**
 * THE ADD GUEST SLOT SPEAKS DIALOG: the picker it opens is a dialog, so the button that opens it promises a
 * dialog with aria-haspopup. The guest's own name button still promises a menu: its picker is a role menu.
 */
/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { EventForm } from "@ohmail/ui/calendar";
import { useEditorRows } from "../../src/calendar/use-editor-rows.js";
import { startDraft } from "../../src/calendar/event-draft.js";
import type { CalendarInvitee } from "@ohmail/wire";

vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useLocale: () => "en",
  useText: () => (key: string) => key,
}));

const guest: CalendarInvitee = {
  address: ["ben", "example.test"].join("@"),
  name: "Ben",
  role: "required",
  answer: "none",
};

function Harness() {
  const rows = useEditorRows({ ...startDraft("2027-01-04", 540), invitees: [guest] }, vi.fn(), {
    canInvite: true,
    canAddAlert: false,
    canAddSecondAlert: false,
    showCall: false,
  });
  const props: ComponentProps<typeof EventForm> = { rows: rows.beforePlace };
  return <EventForm {...props} />;
}

afterEach(cleanup);

it("announces the add guest picker as a dialog", () => {
  const view = render(<Harness />);
  const add = view.getByRole("button", { name: "edit.addInvitees" });
  expect(add.getAttribute("aria-haspopup")).toBe("dialog");
  expect(add.getAttribute("aria-expanded")).toBe("false");
});

it("keeps the guest's name button as a menu", () => {
  const view = render(<Harness />);
  const guestButton = view.container.querySelector(".oh-evform-name");
  expect(guestButton?.getAttribute("aria-haspopup")).toBe("menu");
});
