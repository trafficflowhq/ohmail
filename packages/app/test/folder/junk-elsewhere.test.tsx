/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { MailboxFacts } from "@ohmail/app-logic/mail-state/mail-state";
import type { EngineMessage } from "@ohmail/wire";
import { FOLDERS_ON, listSeat } from "../places/list-seat.js";
import { letter } from "../reader/support/fake-mail.js";

/**
 * THE MAILBOX'S OWN JUNK FOLDER, OPENED FROM THE FOLDERS. ohmail keeps no copy of what lies in it, so its empty list says
 * where that mail is read instead of claiming there is none.
 */

afterEach(cleanup);

const EVERYTHING = "That is everything on your server.";
/** What the page says, its words read across the dot that ends the last one. */
const page = () => document.body.textContent ?? "";
const says = (words: string) => waitFor(() => expect(page()).toContain(words));
const facts = (junkFolder: string | null, id = "mb1") =>
  ({ id, junkFolder, address: `${id}@example.test`, status: "connected" }) as MailboxFacts;

/** A window over the server's Junk that is asked and never answers. */
const WINDOW = new Proxy({}, { get: () => () => new Promise(() => undefined) }) as never;

function open(
  name: string,
  mailboxes: MailboxFacts[],
  { older = true, junk = true, letters = [] as EngineMessage[] } = {},
) {
  const listOlder = vi.fn(async () => ({ state: "ready", items: [], nextCursor: null }));
  const seat = listSeat({
    first: "#/folder/fd1",
    consent: FOLDERS_ON,
    letters,
    more: { "folder:fd1": { id: "fd1", name, mailboxId: "mb1" } },
    mailboxes: async () => mailboxes,
    ...(junk ? { junk: WINDOW } : {}),
    engine: () => ({
      storeCoverage: () => ({ state: older ? "partial" : "whole" }),
      listOlderAvailable: () => older,
      listOlder,
    }),
  });
  return { ...seat, listOlder };
}

it.each([
  ["Junk", true],
  ["Junk", false],
  ["INBOX/Spamverdacht", true],
])("says where the mail of %s is and opens it (older mail on the server: %s)", async (name, older) => {
  const { address } = open(name, [facts(name)], { older });
  await says("Spam is in the Screener");
  expect(page()).not.toContain(EVERYTHING);
  expect(page()).not.toContain("Nothing here");
  fireEvent.click(screen.getByRole("button", { name: "Open Spam" }));
  await waitFor(() => expect(address.read()).toContain("spam"));
});

it("says nothing about the server under a letter that was moved there by hand", async () => {
  const { listOlder } = open("Junk", [facts("Junk")], {
    letters: [letter("j1", { subject: "Parcel", folder: "Junk", mailboxId: "mb1" })],
  });
  await says("Parcel");
  const more = await screen.findByRole("button", { name: "Load older mail" });
  fireEvent.click(more);
  await waitFor(() => expect(listOlder).toHaveBeenCalled());
  await waitFor(() => expect(more.isConnected).toBe(false));
  expect(page()).not.toContain(EVERYTHING);
  expect(page()).not.toContain("Spam is in the Screener");
});

it.each([
  ["another mailbox's Junk", [facts(null), facts("Junk", "mb2")]],
  ["a folder that is only called Junk", [facts("Spam")]],
  ["a mailbox whose facts are not here yet", []],
])("%s stays an ordinary empty folder", async (_what, mailboxes) => {
  const { listOlder } = open("Junk", mailboxes);
  await says("Nothing here");
  await waitFor(() => expect(listOlder).toHaveBeenCalled());
  await says(EVERYTHING);
  expect(page()).not.toContain("Spam is in the Screener");
});

it("where nothing reads the server's Junk, it neither points there nor claims the server has nothing", async () => {
  open("Junk", [facts("Junk")], { junk: false });
  await says("Nothing here");
  expect(page()).not.toContain("Open Spam");
  expect(page()).not.toContain(EVERYTHING);
});
