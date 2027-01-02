/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { Frame } from "../../src/frame/Frame.js";
import { TextProvider } from "../../src/text/index.js";
import trashEn from "../../messages/trash.en.json" with { type: "json" };
import { FOLDERS_ON, LIST_WORDS, listFrame, listSeat } from "./list-seat.js";
import { letter } from "../reader/support/mail.js";
import { quickSearchFrom, quickSearchFromName } from "../../src/place-list/QuickFind.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

/**
 * TRASH AND A FOLDER HAVE THE FIELD EVERY LIST HAS, and their words reach the whole list: both page from the server,
 * so a letter past what is read is found by asking it, and words that find nothing say so once the server has.
 */
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  forgetQuick();
});

const rows = () =>
  screen
    .queryAllByRole("button")
    .filter((button) => button.matches(".oh-row-open"))
    .map((button) => button.getAttribute("aria-label") ?? "");
const type = (name: string, words: string) =>
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value: words } });

/** Fifty deleted letters a page; the one about a lantern is the seventieth, past the first page. */
const deleted = Array.from({ length: 70 }, (_, i) => ({
  ...letter(`gone-${i}`, {
    subject: i === 69 ? "Brass lantern" : `Kiln notes ${i}`,
    date: new Date(Date.UTC(2026, 10, 20, 8, -i)).toISOString(),
    unread: false,
  }),
  trashedAt: new Date(Date.UTC(2026, 10, 21, 8, -i)).toISOString(),
  restoreTo: "INBOX",
}));

function trash(listTrash: (opts: { cursor?: string; q?: string }) => Promise<unknown>) {
  const { host } = listFrame({
    letters: [],
    first: "#/trash",
    consent: FOLDERS_ON,
    engine: () => ({ trashAvailable: () => true, listTrash }),
  });
  render(
    <TextProvider locale="en" messages={{ ...LIST_WORDS, ...trashEn }} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
}

/** The server as this release answers: a page of fifty, and under words every deleted letter they find. */
const server = vi.fn(async (opts: { cursor?: string; q?: string }) => {
  if (opts.q) {
    const q = opts.q.toLowerCase();
    return {
      state: "ready",
      items: deleted.filter((r) => r.subject.toLowerCase().includes(q)),
      nextCursor: null,
      found: true,
    };
  }
  return opts.cursor
    ? { state: "ready", items: deleted.slice(50), nextCursor: null }
    : { state: "ready", items: deleted.slice(0, 50), nextCursor: "page-two" };
});

it("Trash has the field under its title, and its words find a letter past the first page", async () => {
  trash(server);
  await waitFor(() => expect(rows()).toContain("Ben Kiln: Kiln notes 0"));
  expect(rows()).not.toContain("Ben Kiln: Brass lantern");
  type("Search Trash", "lantern");
  await waitFor(() => expect(rows()).toEqual(["Ben Kiln: Brass lantern"]));
  expect(server).toHaveBeenCalledWith(expect.objectContaining({ q: "lantern" }));
});

it("shows a replayed Trash row once and breaks millisecond ties by id in search", async () => {
  const items = deleted.slice(0, 4).map((row) => ({ ...row, trashedAt: deleted[0]!.trashedAt }));
  const labels = (...ids: number[]) => ids.map((i) => `Ben Kiln: Kiln notes ${i}`);
  trash(async ({ q, cursor }) => {
    if (q) return { state: "ready", items, nextCursor: null, found: true };
    // The second letter moved. The server repeats the first letter before the two unread rows.
    return cursor
      ? { state: "ready", items: [items[0], items[2], items[3]], nextCursor: null }
      : { state: "ready", items: items.slice(0, 2), nextCursor: "old-page" };
  });
  await waitFor(() => expect(rows()).toEqual(labels(0, 1)));
  fireEvent.click(await screen.findByRole("button", { name: "Show older" }));
  await waitFor(() => expect(rows()).toEqual(labels(0, 1, 2, 3)));
  type("Search Trash", "kiln");
  await waitFor(() => expect(rows()).toEqual(labels(3, 2, 1, 0)));
});

it("Trash asks a few pages for its words, then offers to look further back", async () => {
  let reads = 0;
  const sparse = vi.fn(async (opts: { cursor?: string; q?: string }) => {
    if (!opts.q) return { state: "ready", items: deleted.slice(0, 50), nextCursor: null };
    reads += 1;
    return { state: "ready", items: [], nextCursor: reads < 10 ? `walk-${reads}` : null, found: true };
  });
  trash(sparse);
  await waitFor(() => expect(rows()).toHaveLength(50));
  type("Search Trash", "zeppelin");
  const further = await screen.findByRole("button", { name: "Show older" });
  expect(reads).toBe(4);
  // Not every page was asked: nothing is said to match nothing yet.
  expect(screen.queryByText("Nothing in Trash matches “zeppelin”.")).toBeNull();
  fireEvent.click(further);
  await waitFor(() => expect(reads).toBe(8));
  fireEvent.click(await screen.findByRole("button", { name: "Show older" }));
  expect(await screen.findByText("Nothing in Trash matches “zeppelin”.")).toBeTruthy();
  expect(reads).toBe(10);
});

it("Trash says when its words find nothing, once the server has answered", async () => {
  trash(server);
  await waitFor(() => expect(rows()).toHaveLength(50));
  type("Search Trash", "zeppelin");
  expect(await screen.findByText("Nothing in Trash matches “zeppelin”.")).toBeTruthy();
  expect(rows()).toEqual([]);
});

it("a server that ignores the words never shows letters they do not find: Trash narrows what it read", async () => {
  const old = vi.fn(async (opts: { cursor?: string; q?: string }) =>
    opts.cursor
      ? { state: "ready", items: deleted.slice(50), nextCursor: null }
      : { state: "ready", items: deleted.slice(0, 50), nextCursor: "page-two" },
  );
  trash(old);
  await waitFor(() => expect(rows()).toHaveLength(50));
  type("Search Trash", "notes 42");
  await waitFor(() => expect(old).toHaveBeenCalledWith(expect.objectContaining({ q: "notes 42" })));
  await waitFor(() => expect(rows()).toEqual(["Ben Kiln: Kiln notes 42"]));
});

const path = "Projects" as ReturnType<typeof letter>["folder"];
const filed = Array.from({ length: 10 }, (_, i) =>
  letter(`filed-${i}`, {
    subject: `Project note ${i}`,
    date: new Date(Date.UTC(2026, 10, 20, 8, -i)).toISOString(),
    folder: path,
    unread: false,
  }),
);
const rose = letter("filed-old", {
  subject: "The rose, smaller",
  folder: path,
  unread: false,
  date: new Date(Date.UTC(2025, 0, 2, 9)).toISOString(),
});
const more = { "folder:projects": { id: "projects", name: path, mailboxId: filed[0]!.mailboxId } };

function folder(listOlder: (view: string, opts: { q?: string }) => Promise<unknown>) {
  listSeat({
    first: "#/folder/projects",
    consent: FOLDERS_ON,
    letters: filed,
    more,
    engine: () => ({
      storeCoverage: () => ({ state: "partial" }),
      listOlderAvailable: () => true,
      listOlder,
      storePageRow: (item: typeof rose) => item,
    }),
  });
}

it("a folder has the field saying its name, and its words find a letter the device does not hold", async () => {
  const listOlder = vi.fn(async (_view: string, opts: { q?: string }) =>
    opts.q === "rose"
      ? { state: "ready", items: [rose], nextCursor: null, found: true }
      : { state: "ready", items: [], nextCursor: null, ...(opts.q ? { found: true } : {}) },
  );
  folder(listOlder);
  await waitFor(() => expect(rows()).toHaveLength(10));
  type("Search Projects", "rose");
  await waitFor(() => expect(rows()).toEqual(["Ben Kiln: The rose, smaller"]));
  // The head says what the folder is known to hold under words: the device's ten plus the one
  // hit the server brings that the device does not hold.
  expect(screen.getByText("11 messages")).toBeTruthy();
  expect(listOlder).toHaveBeenCalledWith(
    "folder",
    expect.objectContaining({ folderId: "projects", q: "rose" }),
  );
  type("Search Projects", "zeppelin");
  expect(await screen.findByText("Nothing in Projects matches “zeppelin”.")).toBeTruthy();
  expect(screen.queryByText("Nothing here")).toBeNull();
});

it.each([
  ["#/trash", "Search Trash"],
  ["#/folder/projects", "Search Projects"],
])("/ at %s puts the caret in the list's field", async (first, name) => {
  const { host } = listFrame({
    letters: filed,
    first,
    consent: FOLDERS_ON,
    more,
    engine: () => ({ trashAvailable: () => true, listTrash: server }),
  });
  render(
    <TextProvider locale="en" messages={{ ...LIST_WORDS, ...trashEn }} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
  const field = await screen.findByRole("textbox", { name });
  fireEvent.keyDown(document.body, { key: "/" });
  expect(document.activeElement).toBe(field);
});

it("Search opened from a folder's field goes back to the folder by its name", async () => {
  const { host, address } = listFrame({
    letters: filed,
    first: "#/folder/projects",
    consent: FOLDERS_ON,
    more,
    /* Enter widens the words to the rest of the mail: this device's index and no store answer. */
    engine: () => ({
      search: () => ({ items: [], similar: [] }),
      serverSearchAvailable: () => false,
      resetStorePages: () => undefined,
      pageSearch: async () => ({ state: "unavailable" }),
    }),
    also: () => ({
      search: {
        id: "search",
        body: "search",
        rail: null,
        panes: { kind: "wide", Wide: () => <p>the search page</p> },
      },
    }),
  });
  render(
    <TextProvider locale="en" messages={LIST_WORDS} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
  type("Search Projects", "note");
  const field = screen.getByRole("textbox", { name: "Search Projects" });
  fireEvent.keyDown(field, { key: "Enter" });
  fireEvent.keyDown(field, { key: "Enter" });
  await screen.findByText("the search page");
  expect(address.read()).toContain("search");
  expect([quickSearchFrom(), quickSearchFromName()]).toEqual(["folder", "Projects"]);
  expect(searchEn.search.backToFolder.replace("{name}", "Projects")).toBe("Back to Projects");
  expect(address.read()).not.toContain("note");
});

it("another folder is another list: its field starts empty", async () => {
  const archived = letter("archived-0", {
    subject: "Archived note",
    folder: "Archive" as typeof path,
    unread: false,
  });
  const { address } = listSeat({
    first: "#/folder/projects",
    consent: FOLDERS_ON,
    letters: [...filed, archived],
    more: { ...more, "folder:archive": { id: "archive", name: "Archive", mailboxId: archived.mailboxId } },
  });
  await waitFor(() => expect(rows()).toHaveLength(10));
  type("Search Projects", "note 3");
  await waitFor(() => expect(rows()).toEqual(["Ben Kiln: Project note 3"]));
  act(() => address.visit("#/folder/archive"));
  const field = await screen.findByRole("textbox", { name: "Search Archive" });
  expect((field as HTMLInputElement).value).toBe("");
  await waitFor(() => expect(rows()).toEqual(["Ben Kiln: Archived note"]));
});

it.each([
  ["#/trash", "Search Trash", "all"],
  ["#/trash", "Search Trash", "enter"],
  ["#/folder/projects", "Search Projects", "plain http"],
  ["#/folder/projects", "Search Projects", "all"],
  ["#/trash", "Search Trash", "filters"],
  ["#/folder/projects", "Search Projects", "filters"],
  ["#/trash", "Search Trash", "elsewhere"],
  ["#/folder/projects", "Search Projects", "elsewhere"],
])("keeps the question private from %s via %s and %s", async (first, name, way) => {
  const outside = letter("outside", { subject: "Lantern workshop", hasAttachments: true });
  const { host, address } = listFrame({
    letters: [...filed, outside],
    first,
    consent: FOLDERS_ON,
    more,
    engine: () => ({
      trashAvailable: () => true,
      listTrash: server,
      search: () => ({ items: [{ message: outside, score: 1, matches: [] }], similar: [] }),
      warmSearchIndex: async () => undefined,
      searchSenders: async () => [],
      searchPlaces: async () => [],
      serverSearchAvailable: () => false,
      resetStorePages: () => undefined,
      pageSearch: async () => ({ state: "unavailable" }),
    }),
  });
  const mount = () =>
    render(
      <TextProvider
        locale="en"
        messages={{ ...LIST_WORDS, ...trashEn, ...searchEn }}
        timeZone="Europe/Zurich"
      >
        <Frame host={host} />
      </TextProvider>,
    );
  const view = mount();
  const field = await screen.findByRole("textbox", { name });
  type(name, "lantern");
  if (way === "plain http") {
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
  }
  if (way !== "all") fireEvent.keyDown(field, { key: "Enter" });
  if (way === "elsewhere") fireEvent.click(await screen.findByRole("button", { name: /Lantern workshop/ }));
  else if (way === "enter" || way === "plain http") fireEvent.keyDown(field, { key: "Enter" });
  else
    fireEvent.click(
      screen.getByRole("button", { name: way === "all" ? /Search all mail/ : "Search with filters" }),
    );
  const search = await screen.findByRole("textbox", { name: "Search" });
  expect((search as HTMLInputElement).value).toBe("lantern");
  const files = screen.getByRole("button", { name: "Has attachment" });
  fireEvent.click(files);
  await waitFor(() => expect(files.getAttribute("aria-pressed")).toBe("true"));
  fireEvent.click(files);
  await waitFor(() => expect(files.getAttribute("aria-pressed")).toBe("false"));
  expect(address.read()).not.toContain("lantern");
  if (way === "elsewhere") expect(address.read()).toContain("/m/outside");
  const written = address.writes.length;
  type("Search", "candle");
  await waitFor(() => expect((search as HTMLInputElement).value).toBe("candle"));
  // The address takes the words once the field rests, under the same private name.
  await waitFor(() => expect(address.writes.length).toBeGreaterThan(written), { timeout: 3_000 });
  const shared = address.read();
  act(() => address.visit(first));
  await screen.findByRole("textbox", { name });
  act(() => address.visit(shared));
  expect(await screen.findByDisplayValue("candle")).toBeTruthy();
  expect(address.writes.some(({ next }) => /lantern|candle/.test(next))).toBe(false);
  view.unmount();
  mount();
  expect(((await screen.findByRole("textbox", { name: "Search" })) as HTMLInputElement).value).toBe("");
});
