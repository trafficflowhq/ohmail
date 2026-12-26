/** @vitest-environment jsdom */
/** Opening Move over a picked set reuses the selection's rows: it never rescans the folder's rows by picked id. */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { letter } from "../reader/support/mail.js";
import { FOLDERS_ON, listSeat, sent } from "../places/list-seat.js";

/** Every membership scan the picked ids' includes makes, so the test can see whether Move opened by scanning. */
const scan = vi.hoisted(() => vi.fn());

vi.mock("../../src/place-list/use-row-selection.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/place-list/use-row-selection.js")>();
  return {
    ...real,
    useMailRowSelection: (...args: Parameters<typeof real.useMailRowSelection>) => {
      const selection = real.useMailRowSelection(...args);
      /* The first listed row stands picked; the ids' includes reports each scan through the shared spy. */
      const ids = args[0].rows.slice(0, 1).map(({ id }) => id);
      const rowProps = (id: string) => ({ ...selection.rowProps(id), picked: id === ids[0] });
      ids.includes = (id: string) => {
        scan(id);
        return Array.prototype.includes.call(ids, id);
      };
      return { ...selection, active: true, rowProps, ids };
    },
  };
});

vi.mock("../../src/place-list/MailSelectionFoot.js", () => ({
  MailSelectionFoot: ({ moveToFolder }: { moveToFolder?: (anchor: HTMLElement) => void }) =>
    moveToFolder ? <button onClick={(event) => moveToFolder(event.currentTarget)}>Batch</button> : null,
}));

const clay = "Projects/Clay" as EngineMessage["folder"];
const at = (day: number, id: string, subject: string): EngineMessage => {
  const when = new Date(Date.UTC(2026, 10, day, 9)).toISOString();
  return letter(id, { date: when, arrivedAt: when, subject, folder: clay });
};
const folder = (id: string, name: string) => ({ id, name, mailboxId: "mb-1", mailbox: "me@studio.example" });
const MORE = { "folder:f1": folder("f1", "Projects/Clay"), "folder:f2": folder("f2", "Archive") };
const FACTS = async () => [
  {
    id: "mb-1",
    address: "me@studio.example",
    status: "active",
    errorCode: null,
    disabledReason: null,
    syncBlockedReason: null,
    syncBlockedSince: null,
    lastSyncAt: null,
    junkFolder: "Junk",
  },
];
/* The newer picked letter b and the older a, both in Clay. */
const LETTERS = [at(11, "b", "New glaze"), at(10, "a", "Old kiln notes")];
const SEAT = { more: MORE, first: "#/folder/f1", consent: FOLDERS_ON, mailboxes: FACTS };

const rows = (): HTMLElement[] =>
  screen
    .queryAllByRole("button")
    .filter((button) => button.matches(".oh-row-open"))
    .map((b) => b.parentElement!);

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The list settles and the Batch button opens the move ask; clear the spy before this. */
async function openBatch() {
  await waitFor(() => expect(rows().map((row) => row.dataset.id)).toEqual(["b", "a"]));
  fireEvent.click(await screen.findByRole("button", { name: "Batch" }));
  return screen.findByRole("menu", { name: "Move" });
}

describe("opening the batch Move over the picked rows", () => {
  it("shows the Move menu and scans nothing through the picked ids' includes", async () => {
    listSeat({ letters: LETTERS, ...SEAT });
    scan.mockClear();
    const menu = await openBatch();
    expect(within(menu).getByRole("menuitem", { name: /Archive/ })).toBeTruthy();
    expect(scan).not.toHaveBeenCalled();
  });

  it("moving from the batch ask sends the one picked letter's move, no other", async () => {
    const { mail } = listSeat({ letters: LETTERS, ...SEAT });
    const menu = await openBatch();
    await act(async () => {
      fireEvent.click(within(menu).getByRole("menuitem", { name: /Archive/ }));
    });
    expect(sent(mail)).toEqual(["move b Archive"]);
  });
});
