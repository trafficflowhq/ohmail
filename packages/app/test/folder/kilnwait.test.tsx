/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { FOLDERS_ON, listSeat } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";

/**
 * UNDER A FOLDER'S FIELD, WITH A LOCAL MATCH ALREADY VISIBLE and the server read still held: the loading button
 * keeps taking focus, says it is busy, and a press while held asks the server nothing again.
 */
afterEach(() => {
  cleanup();
  forgetQuick();
});

const path = "Projects" as ReturnType<typeof letter>["folder"];
const kiln = letter("kiln-note", { folder: path, subject: "Rose kiln", unread: false });
const more = { "folder:projects": { id: "projects", name: path, mailboxId: kiln.mailboxId } };

it("with a local match visible the loading button stays focusable and asks nothing while held", async () => {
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

  const loading = screen.getByRole("button", { name: "Looking further back…" });
  expect(loading.matches("button:disabled")).toBe(false);
  expect(loading.getAttribute("aria-busy")).toBe("true");
  expect(loading.getAttribute("aria-disabled")).toBe("true");
  loading.focus();
  expect(document.activeElement).toBe(loading);
  fireEvent.click(loading);
  const asked = listOlder.mock.calls.filter(([, opts]) => opts.q === "rose");
  expect(asked).toHaveLength(1);

  await act(async () => {
    settle({ state: "ready", items: [], nextCursor: null, found: true });
  });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Looking further back…" })).toBeNull());
  expect(screen.getByRole("button", { name: /Rose kiln/ })).toBeTruthy();
});
