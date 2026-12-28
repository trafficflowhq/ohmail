/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FOLDERS_ON, listSeat } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";

/**
 * The older-mail controls swap as the server answers (button → refusal line → loading line). A press that came from
 * the control moves the keyboard onto the list's scroller first, so removing the control never drops focus to the
 * page's body. A press that did not comes from elsewhere: the keyboard is never taken.
 */
afterEach(cleanup);

const path = "Projects" as ReturnType<typeof letter>["folder"];
const cedar = letter("cedar-hold", { folder: path, subject: "Cedar hold", unread: false });
const more = { "folder:projects": { id: "projects", name: path, mailboxId: cedar.mailboxId } };

function seatWith(listOlder: ReturnType<typeof vi.fn>) {
  listSeat({
    first: "#/folder/projects",
    consent: FOLDERS_ON,
    letters: [cedar],
    more,
    engine: () => ({
      storeCoverage: () => ({ state: "partial" }),
      listOlderAvailable: () => true,
      listOlder,
    }),
  });
}

it("keeps the keyboard on the list's scroller when a press replaces the control", async () => {
  let settle!: (answer: unknown) => void;
  const held = new Promise((done) => {
    settle = done;
  });
  let calls = 0;
  const listOlder = vi.fn(() => {
    calls += 1;
    return calls === 1 ? Promise.resolve({ state: "failed", code: null, error: "offline" }) : held;
  });
  seatWith(listOlder);
  const load = await screen.findByRole("button", { name: "Load older mail" });
  const scroller = load.closest<HTMLElement>(".pl-scroll");
  expect(scroller).toBeTruthy();

  load.focus();
  fireEvent.click(load);
  const retry = await screen.findByRole("button", { name: "Try again" });
  // The refused button is gone; the keyboard did not fall with it.
  expect(scroller?.ownerDocument.activeElement).toBe(scroller);

  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(listOlder).toHaveBeenCalledTimes(2));
  // The refusal line is gone while the wait runs; the keyboard stayed on the scroller.
  expect(scroller?.ownerDocument.activeElement).toBe(scroller);

  await act(async () => {
    settle({ state: "ready", items: [], nextCursor: null });
  });
});

it("leaves the keyboard where it stood when the press did not come from the control", async () => {
  const listOlder = vi.fn().mockResolvedValue({ state: "ready", items: [], nextCursor: null });
  seatWith(listOlder);
  const load = await screen.findByRole("button", { name: "Load older mail" });
  const scroller = load.closest<HTMLElement>(".pl-scroll");
  expect(scroller).toBeTruthy();

  scroller?.focus();
  fireEvent.click(load);
  await waitFor(() => expect(listOlder).toHaveBeenCalledTimes(1));
  expect(scroller?.ownerDocument.activeElement).toBe(scroller);
});
