/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FOLDERS_ON, listSeat } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";

/**
 * While a folder waits on the server for older mail, only the standing voice-only status speaks the wait:
 * the visible loading line stays hidden from assistive tech, so the words are announced exactly once.
 */
afterEach(cleanup);

const path = "Projects" as ReturnType<typeof letter>["folder"];
const kiln = letter("kiln-hold", { folder: path, subject: "Kiln hold", unread: false });
const more = { "folder:projects": { id: "projects", name: path, mailboxId: kiln.mailboxId } };
const phrase = "Looking further back…";

function spokenStatuses(): HTMLElement[] {
  return screen.getAllByRole("status").filter((node) => node.textContent?.includes(phrase));
}

it("speaks the folder's wait once, in the standing quiet status, while the server is asked", async () => {
  let settle!: (answer: unknown) => void;
  const held = new Promise((done) => {
    settle = done;
  });
  const listOlder = vi.fn(() => held);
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
  const load = await screen.findByRole("button", { name: "Load older mail" });
  // The quiet status stands empty under the list, before the older controls.
  const standing = screen.getAllByRole("status").filter((node) => node.className.includes("oh-vh"));
  expect(standing).toHaveLength(1);
  const status = standing[0]!;
  expect(status.parentElement?.contains(load)).toBe(true);
  expect(status.textContent).toBe("");

  fireEvent.click(load);
  await waitFor(() => expect(listOlder).toHaveBeenCalledTimes(1));

  const said = spokenStatuses();
  expect(said).toHaveLength(1);
  expect(said[0]).toBe(status);
  expect(status?.getAttribute("aria-busy")).toBeNull();
  const visible = screen.getAllByText(phrase).filter((node) => node.tagName === "P");
  expect(visible).toHaveLength(1);
  expect(visible[0]?.getAttribute("aria-hidden")).toBe("true");

  await act(async () => {
    settle({ state: "ready", items: [], nextCursor: null });
  });
  await waitFor(() => expect(screen.queryByText("That is everything on your server.")).toBeTruthy());
  expect(status?.isConnected).toBe(true);
  expect(status?.textContent).toBe("");
  expect(listOlder).toHaveBeenCalledTimes(1);
});
