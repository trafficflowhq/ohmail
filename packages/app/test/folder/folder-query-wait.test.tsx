/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { FOLDERS_ON, listSeat } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";

/**
 * UNDER A FOLDER'S FIELD, WHILE THE SERVER IS STILL ASKED AND THE DEVICE HOLDS NO MATCH: a quiet voice-only status
 * says the search looks further back, and the letter the server finds joins the rows once the read answers.
 */
afterEach(() => {
  cleanup();
  forgetQuick();
});

const path = "Projects" as ReturnType<typeof letter>["folder"];
const kiln = letter("kiln-note", { folder: path, subject: "Kiln", unread: false });
const rose = letter("rose-old", {
  subject: "The rose, smaller",
  folder: path,
  unread: false,
  date: new Date(Date.UTC(2025, 0, 2, 9)).toISOString(),
});
const more = { "folder:projects": { id: "projects", name: path, mailboxId: kiln.mailboxId } };

it("a held server read says the folder looks further back, and the letter joins once it answers", async () => {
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
      storePageRow: (item: typeof rose) => item,
    }),
  });
  await screen.findByRole("button", { name: /Kiln/ });
  fireEvent.change(screen.getByRole("textbox", { name: "Search Projects" }), {
    target: { value: "rose" },
  });
  await waitFor(() =>
    expect(listOlder).toHaveBeenCalledWith("folder", expect.objectContaining({ q: "rose" })),
  );
  const said = screen.queryAllByText("Looking further back…");
  expect(said).toHaveLength(1);
  const status = said[0]!.closest('[role="status"]');
  expect(status).toBeTruthy();
  expect(status!.className).toContain("oh-vh");
  expect(status!.getAttribute("aria-busy")).toBeNull();
  // The verdict that nothing matches stands back while the server read is held.
  expect(screen.queryByText(/Nothing in Projects matches/)).toBeNull();

  await act(async () => {
    settle({ state: "ready", items: [rose], nextCursor: null, found: true });
  });
  await waitFor(() => expect(screen.queryAllByText("Looking further back…")).toHaveLength(0));
  const row = screen.getByRole("button", { name: /The rose, smaller/ });
  expect(row.matches(".oh-row-open")).toBe(true);
});
