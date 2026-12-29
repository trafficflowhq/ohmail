/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { FOLDERS_ON, listSeat } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";

/**
 * UNDER A FOLDER'S FIELD, WHEN THE FINAL ANSWER ARRIVES and the button that was pressed is replaced by nothing:
 * a keyboard that stood on the busy button moves onto the list's scroller; a keyboard on the field stays there.
 */
afterEach(() => {
  cleanup();
  forgetQuick();
});

const path = "Projects" as ReturnType<typeof letter>["folder"];
const kiln = letter("kiln-note", { folder: path, subject: "Rose kiln", unread: false });
const more = { "folder:projects": { id: "projects", name: path, mailboxId: kiln.mailboxId } };

async function searchHeld() {
  let settle!: (answer: unknown) => void;
  const held = new Promise((done) => {
    settle = done;
  });
  const listOlder = vi.fn((_view: string, opts: { q?: string }) =>
    opts.q === "rose" ? held : Promise.resolve({ state: "ready", items: [], nextCursor: null }),
  );
  listSeat({
    first: "#/folder/projects",
    consent: FOLDERS_ON,
    letters: [kiln],
    more,
    engine: () => ({
      storeCoverage: () => ({ state: "partial" }),
      listOlderAvailable: () => true,
      listOlder,
    }),
  });
  await screen.findByRole("button", { name: /Rose kiln/ });
  fireEvent.change(screen.getByRole("textbox", { name: "Search Projects" }), {
    target: { value: "rose" },
  });
  await waitFor(() =>
    expect(listOlder).toHaveBeenCalledWith("folder", expect.objectContaining({ q: "rose" })),
  );
  return settle;
}

async function resolveFinal(settle: (answer: unknown) => void) {
  await act(async () => {
    settle({ state: "ready", items: [], nextCursor: null, found: true });
  });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Looking further back…" })).toBeNull());
}

it("the keyboard on the busy button moves onto the list's scroller when the button is gone", async () => {
  const settle = await searchHeld();
  const busy = screen.getByRole("button", { name: "Looking further back…" });
  busy.focus();
  const scroller = busy.closest(".pl-scroll");
  expect(scroller).toBeTruthy();
  await resolveFinal(settle);
  expect(screen.getByRole("button", { name: /Rose kiln/ })).toBeTruthy();
  expect(document.activeElement).toBe(scroller);
});

it("the keyboard on the search field stays on the field when the button is gone", async () => {
  const settle = await searchHeld();
  const field = screen.getByRole("textbox", { name: "Search Projects" });
  field.focus();
  await resolveFinal(settle);
  expect(screen.getByRole("button", { name: /Rose kiln/ })).toBeTruthy();
  expect(document.activeElement).toBe(field);
});
