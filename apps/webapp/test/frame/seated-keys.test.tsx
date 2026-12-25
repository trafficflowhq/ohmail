/** @vitest-environment jsdom */
import "../../../../test/support/skipped-waits.js";
/**
 * Read the whole shortcut registry of the mounted Ohbox against the shipped bindings, with the current Studio
 * names and focus ownership in `seatedTable`. Test both the documented table and the binding that wins a press.
 *
 * WITH ROWS PICKED the sorted rows cannot say which of two bindings of one chord runs: that state is also read chord
 * by chord, the first enabled binding in the registry's own order, which is the order a key press walks.
 *
 * AT 390 WIDE the same, against the two states the shipped shell's table was read in there (nothing open; a letter
 * opened by a press, which stood in its sheet over the list).
 */
import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSessionTruthForTests } from "@ohmail/app-logic/session/session-truth";
import { resetStorageOwnerForTest } from "@ohmail/app-logic/storage/storage-owner";
import { mailSettings, NO_PANE_PARTS } from "@ohmail/app/mail";
import en from "../../messages/en.json";
import base from "./fixtures/keys-at-the-ohbox.base.json";
import compactSelection from "./fixtures/keys-at-the-ohbox-compact-selection.base.json";
import { act, message, mountShell, stubDom, unmountAll, waitFor } from "../_draft-shell.js";
import {
  ISO, installConfirmEnv, mountCloudShell, refresh204, rememberOwner, scriptRefresh, scriptSession,
  scriptSync, sessionFull, syncPage, teardownConfirmEnv, tick,
} from "../fixtures/cloud-confirm-shell.js";

// The editor documents its own commands. They must never win in the frame registry. The editor also takes the
// Cyrillic-keyboard twins of undo and redo; the list names the chords every keyboard has.
const writerHelp = [
  "Escape|Keep as draft",
  "mod+k|Link",
  "mod+shift+c|Inline code",
  "mod+e|Inline code",
  "mod+alt+shift+c|Code block",
  "mod+alt+c|Code block",
  "mod+b|Bold",
  "mod+shift+b|Quote",
  "mod+shift+8|Bulleted list",
  "mod+i|Italic",
  "mod+shift+7|Numbered list",
  "mod+shift+s|Strikethrough",
  "mod+u|Underline",
  "mod+alt+0|Paragraph",
  "mod+alt+1|Large heading",
  "mod+alt+2|Medium heading",
  "mod+alt+3|Small heading",
  "mod+z|Undo typing",
  "mod+shift+z|Redo typing",
  "mod+y|Redo typing",
].map((row) => `${row}|help`);

const table = vi.hoisted(() => ({ rows: [] as string[] }));

/* What the new shell BINDS: the frame's own key registry, read where the frame mounts it (its zone cursor stands in
   the registry the frame provides), every binding with its chord, label and state, as the `?` sheet is drawn from it. */
vi.mock("@ohmail/app-logic/keys", async (load) => {
  const real = await load<typeof import("@ohmail/app-logic/keys")>();
  return {
    ...real,
    ZoneCursor: () => {
      table.rows = real.useKeymap().bindings.map(
        (b) => `${b.chord}|${b.label}|${b.helpOnly ? "help" : b.disabled ? `off${b.disabledReason ? `:${b.disabledReason}` : ""}` : "on"}`,
      );
      return real.ZoneCursor();
    },
  };
});
// Loaded here, after the fixtures set the build's address and before the first case, so no case's limit pays for a cold load.
await import("../_mail-shell.js");
const keySheet = () => screen.queryByRole("dialog", { name: en.shortcuts.title });
const nothingToUndo = en.shortcuts.nothingToUndo.replace(/\.$/, "");

/** The window at a width, as today's own narrow rule and the frame's plan both read it. */
function sized(w: number, hgt: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: w });
  Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: hgt });
  Object.defineProperty(window, "matchMedia", {
    configurable: true, writable: true,
    value: (query: string) => {
      const max = /max-width:\s*([\d.]+)px/.exec(query);
      const min = /min-width:\s*([\d.]+)px/.exec(query);
      const matches = (max === null || w <= Number(max[1])) && (min === null || w >= Number(min[1])) && (max !== null || min !== null);
      return {
        matches, media: query, onchange: null, addListener() {}, removeListener() {},
        addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
      };
    },
  });
}

const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role=list] .oh-row-open')];
const letter = (): Element | null => document.querySelector('[role="region"][aria-label="Open message"] article');

beforeEach(() => {
  try { window.localStorage.clear(); window.sessionStorage.clear(); } catch { /* storage blocked */ }
  stubDom();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  sized(1440, 900);
  table.rows = [];
});
afterEach(async () => {
  await unmountAll();
});

const enabled = (table_: readonly string[]): string[] => table_.filter((r) => r.endsWith("|on")).map((r) => r.split("|")[0]!);
const twice = (chords: readonly string[]): string[] => [...new Set(chords.filter((c, i) => chords.indexOf(c) !== i))];
/** Chord by chord, the binding a press runs: the first enabled one, in the order the table was read. */
const runs = (table_: readonly string[]): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const r of table_) {
    const [chord, label, state] = r.split("|") as [string, string, string];
    if (state === "on" && !(chord in out)) out[chord] = label;
  }
  return out;
};
/**
 * Escape closes the open letter beside a list as it does over one column. The old table read it resting
 * with rows picked. Read the close wherever a letter is open beside the list.
 */
const escapeBeside = (was: readonly string[]): string[] =>
  was.map((r) => (r === "Escape|Close what is open|off" ? "Escape|Close what is open|on" : r));
const pickedRows = (): number => rows().filter((r) => r.parentElement!.hasAttribute("data-picked")).length;
async function key(k: string, init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init }));
  });
}

async function mountSeatedOhbox(...ids: string[]) {
  const { WEB_PANE_PARTS } = await import("../../app/(product)/mailbox/pane-parts");
  const settings = mailSettings({ ...NO_PANE_PARTS, general: WEB_PANE_PARTS.general });
  await mountShell("#/ohbox", ids.map((id) => message(id)), [], { places: { settings } });
}

async function verifyTagOwner(zone: "list" | "reader") {
  const bar = within(screen.getByRole("toolbar", { name: "Actions" })).getByRole("button", { name: "More" });
  const target = zone === "list" ? rows()[0]! : bar;
  /* With the letter open its own bar owns the key t, wherever the keys are: the one row that registers is the
     bar's, the press opens its picker from either zone. After Escape the keys stand on where the press came
     from: the bar's control when the keys stood on the bar, and the row itself when they stood on a list row. */
  await act(async () => { target.focus(); });
  expect(document.activeElement).toBe(target);
  expect(document.documentElement.dataset.zone).toBe(zone);
  expect(table.rows.filter((row) => row.startsWith("t|"))).toEqual(["t|Tag|on"]);
  expect(runs(table.rows).t).toBe("Tag");
  await key("t");
  expect(screen.getByRole("menu", { name: en.tag.pickerAria })).toBeTruthy();
  await key("Escape");
  expect(document.activeElement).toBe(target);
}

describe("the keys at the seated Ohbox", () => {
  it("the table is the shipped shell's row for row, with nothing open and with a letter open, and no chord runs twice", async () => {
    await mountSeatedOhbox("m1", "m2", "m3");
    await waitFor(() => rows().length === 3, "the seated list");
    const nothingOpen = [...table.rows];
    await act(async () => { rows()[0]!.click(); });
    await waitFor(() => letter() !== null, "the open letter");
    const letterOpen = [...table.rows];

    const wasNothingOpen = seatedTable(base.nothingOpen, false, false);
    const wasLetterOpen = seatedTable(escapeBeside(base.letterOpen), false, false);
    expect.soft([...nothingOpen].sort(), "with nothing open").toEqual([...wasNothingOpen].sort());
    expect.soft([...letterOpen].sort(), "with a letter open").toEqual([...wasLetterOpen].sort());
    /* The shipped table binds some chords twice by design, live in turn (Escape's cascade, the arrows by zone): no
       chord may be live more often here than there. */
    expect.soft(twice(enabled(nothingOpen)).sort(), "chords live twice with nothing open").toEqual(twice(enabled(wasNothingOpen)).sort());
    expect.soft(twice(enabled(letterOpen)).sort(), "chords live twice with a letter open").toEqual(twice(enabled(wasLetterOpen)).sort());
    await verifyTagOwner("list");
  }, 60_000);

  it("a letter open with two rows picked: the table is the shipped shell's, and chord by chord the binding that runs is the selection's", async () => {
    await mountSeatedOhbox("m1", "m2", "m3", "m4");
    await waitFor(() => rows().length === 4, "the seated list");
    await act(async () => { rows()[1]!.click(); });
    await waitFor(() => letter() !== null, "the open letter");
    await act(async () => { rows()[1]!.focus(); });
    await key("x");
    await waitFor(() => pickedRows() === 1, "x picked the open row");
    const opened = window.location.hash;
    await key("j");
    await waitFor(() => window.location.hash !== opened, "j showed the next row's letter");
    await key("x");
    await waitFor(() => pickedRows() === 2, "x picked it too");
    const rowsPicked = [...table.rows];

    const wasPicked = seatedTable(escapeBeside(base.letterOpenRowsPicked), false, true);
    expect.soft([...rowsPicked].sort(), "with a letter open and rows picked").toEqual([...wasPicked].sort());
    expect.soft(runs(rowsPicked), "chord by chord, the binding that runs").toEqual(runs(wasPicked));
    expect.soft(twice(enabled(rowsPicked)).sort(), "chords live twice").toEqual(twice(enabled(wasPicked)).sort());
    await key("Escape");
    expect(pickedRows()).toBe(0);
    expect(letter()).not.toBeNull();
    const listFocus = document.activeElement as HTMLElement;
    await verifyTagOwner("reader");
    await act(async () => { listFocus.focus(); });
    await key("Escape");
    expect(letter()).toBeNull();
  }, 60_000);

  it("at 390 wide the table is the shipped shell's row for row, with nothing open and with a letter over the list, and no chord runs twice", async () => {
    sized(390, 844);
    await mountSeatedOhbox("m1", "m2", "m3");
    await waitFor(() => rows().length === 3, "the seated list");
    const nothingOpen = [...table.rows];
    /* A press enters the row: its letter stands over the list, as the shipped shell's sheet did. */
    await act(async () => { rows()[0]!.click(); });
    await waitFor(() => letter() !== null, "the letter over the list");
    const letterOpen = [...table.rows];

    const wasNothingOpen = seatedTable(base.nothingOpenNarrow, false, false);
    const wasLetterOpen = seatedTable(base.letterOpenNarrow, true, false);
    expect.soft([...nothingOpen].sort(), "with nothing open").toEqual([...wasNothingOpen].sort());
    expect.soft(runs(nothingOpen), "chord by chord, the binding that runs with nothing open").toEqual(runs(wasNothingOpen));
    expect.soft([...letterOpen].sort(), "with a letter open").toEqual([...wasLetterOpen].sort());
    expect.soft(runs(letterOpen), "chord by chord, the binding that runs with a letter open").toEqual(runs(wasLetterOpen));
    expect.soft(twice(enabled(nothingOpen)).sort(), "chords live twice with nothing open").toEqual(twice(enabled(wasNothingOpen)).sort());
    expect.soft(twice(enabled(letterOpen)).sort(), "chords live twice with a letter open").toEqual(twice(enabled(wasLetterOpen)).sort());
  }, 60_000);

  it("at 800 wide the layout has one lateral walk and no layout toggle", async () => {
    sized(800, 900);
    await mountSeatedOhbox("m1", "m2", "m3");
    await waitFor(() => rows().length === 3, "the seated list");
    const row = screen.getByRole("button", { name: "The colleague: Subject m1" });
    await act(async () => { row.click(); row.focus(); });
    const reading = screen.getByRole("region", { name: en.frame.landmark.reading });
    const opened = window.location.hash;

    expect(table.rows.filter((row) => row.startsWith("w|"))).toEqual([]);
    await key("w");
    expect(window.location.hash).toBe(opened);
    expect(screen.getByRole("region", { name: en.frame.landmark.reading })).toBe(reading);

    for (const chord of ["ArrowLeft", "h"]) {
      await key("l");
      expect(reading.contains(document.activeElement)).toBe(true);
      expect(table.rows.filter((row) => row.startsWith(`${chord}|${en.shortcuts.zoneList}|`)))
        .toEqual([`${chord}|${en.shortcuts.zoneList}|on`]);
      await key(chord);
      expect(document.activeElement).toBe(row);
      expect(window.location.hash).toBe(opened);
    }
  });

  it("the app's keys stand at the seated Ohbox: c, /, g and a place's letter, ?, z", async () => {
    await mountShell("#/ohbox", [message("m1"), message("m2")]);
    await waitFor(() => rows().length === 2, "the seated list");
    await key("?");
    await waitFor(() => keySheet() !== null, "? opens the key sheet");
    await key("?");
    await waitFor(() => keySheet() === null, "? closes it again");

    await key("z");
    await waitFor(() => document.body.textContent!.includes(nothingToUndo), "z answers");
    expect(document.body.textContent, "z with nothing armed says so").toContain(nothingToUndo);

    await key("g");
    await key("h");
    await waitFor(() => /^#\/history(?:\/m\/[^/]+)?$/.test(window.location.hash), "g h goes to History");
    expect(screen.getByRole("heading", { name: "History" })).toBeTruthy();
    await key("g");
    await key("o");
    await waitFor(() => window.location.hash === "#/ohbox" && rows().length === 2, "g o comes back to the seated Ohbox");
    await key("/");
    await waitFor(() => document.activeElement?.getAttribute("aria-label") === "Search the Ohbox", "/ focuses the list search");
    expect(window.location.hash).toBe("#/ohbox");
    await act(async () => { fireEvent.change(document.activeElement!, { target: { value: "colleague" } }); });
    await key("Enter");
    expect(window.location.hash).toBe("#/ohbox");
    await key("Enter");
    await waitFor(() => window.location.hash.startsWith("#/search?"), "the list query opens in Search");
    expect(window.location.hash).toContain("colleague");
    await key("Escape");
    await key("Escape");
    await waitFor(() => window.location.hash === "#/ohbox" && rows().length === 2, "Escape returns to the Ohbox list");
    await key("/");
    await key("Escape");
    await waitFor(() => (screen.getByRole("textbox", { name: "Search the Ohbox" }) as HTMLInputElement).value === "", "Escape clears the list query");
    await key("Escape");
    await key("c");
    await waitFor(() => screen.queryByRole("textbox", { name: en.compose.subject }) !== null, "c reaches the composer");
  }, 60_000);
});

/** Return each planted letter and its authentic screening rule in the same sync page. */
async function seatLetters() {
  const seeded = await Promise.all(["One", "Two", "Three", "Four"].map((subject) => syncPage(subject).json()));
  const creates = seeded
    .flatMap((page) => page.changes.creates)
    .map((create, i) => ({ ...create, updatedAt: ISO, seq: i + 1 }));
  scriptSync(() => Response.json({
    changes: { creates, updates: [], moves: [], deletes: [] },
    cursor: "c1", hasMore: false, serverTime: ISO,
  }));
  window.location.hash = "#/ohbox";
  await mountCloudShell();
  await tick(2500);
  expect(rows()).toHaveLength(4);
}

function seatedTable(original: readonly string[], narrowOpen: boolean, picked: boolean): string[] {
  const studioNames: Record<string, string> = {
    "Go to Answer Later": "Go to Later",
    "Change this sender's screening": "Send this sender to a place",
    "Move it to Trash": "Move to Trash",
    "Queue it for the Reply Run": "Later",
    "Resurface it later": "Resurface",
    "Delete — asks first": "Move to Trash",
    "Park it (out of the way, still here)": "Park",
    "Move to another place": "Move",
    "Reply inside the message": "Reply",
    "Forward the message on": "Forward",
    "Reply to everyone on the message": "Reply all",
  };
  const expected = original.flatMap((row) => {
    const [chord, label, availability] = row.split("|") as [string, string, string];
    if (chord === "s" && availability === "off:no_cursor") return [row];
    if (chord === "/" && label === "Search") return [`/|Search this list|${availability}`];
    if (chord === "ArrowDown" && label === "Scroll the open message")
      return [row, `PageDown|${label}|${availability}`, `PageUp|${label}|${availability}`];
    if (chord === "w" && label === "Switch layout (Zero / classic)") return [];
    if (chord === "?" && window.innerWidth === 390) return [];
    if (chord === "t") {
      // The open letter's tags are chosen at its own bar, wherever the keys are: with a letter open one t
      // row registers there, and the list's own row for the message rests. The picked rows keep theirs.
      if (availability === "on" && label === "Tag the message") return [`t|Tag|on`];
    }
    return [`${chord}|${studioNames[label] ?? label}|${availability}`];
  });
  /* The old Zero sheet's dormant exit leaves with the sheet. Keep the zone walk's own declaration. */
  for (const retired of ["ArrowLeft|Back to the list|off", "h|Back to the list|off"]) {
    const duplicate = expected.indexOf(retired);
    if (duplicate >= 0) expected.splice(duplicate, 1);
  }
  expected.push(...writerHelp);
  // A desktop place can open its mail in another window; the phone cannot.
  if (window.innerWidth !== 390) expected.push("mod+shift+.|Open in new window|on");
  if (picked) expected.push("q|Ask me again for the selection's senders|on");
  /* Newer than the snapshot: the choose-all chord stands with the extend chords above, which the list binds
     wherever it binds them, and every state here has rows, so it stands on in each. */
  expected.push("mod+a|Choose all|on");
  if (narrowOpen) expected.push("Escape|Close what is open|off"); // The beside-the-list fallback rests under the sheet.
  if (picked && !narrowOpen) {
    // The selected rows clear before the frame can close the letter beside them.
    const close = expected.indexOf("Escape|Close what is open|on");
    expected.push(...expected.splice(close, 1));
  }
  return expected;
}

function expectSwitchTable(original: readonly string[], narrowOpen: boolean, picked: boolean) {
  const expected = seatedTable(original, narrowOpen, picked).map((row) =>
    // The Cloud fixture offers Pull and registers Trash.
    row === "p|Pull new mail now|off" ? "p|Pull new mail now|on" :
      row === "g t|Go to Trash|off:trash_unavailable" ? "g t|Go to Trash|on" : row,
  );
  expected.push("mod+shift+y|Draft reply|help");
  expect.soft([...table.rows].sort()).toEqual([...expected].sort());
  expect.soft(runs(table.rows)).toEqual(runs(expected));
  expect.soft(twice(enabled(table.rows)).sort()).toEqual(twice(enabled(expected)).sort());
}

describe("keys available in the mounted mail frame", () => {
  beforeEach(() => {
    resetSessionTruthForTests();
    installConfirmEnv();
    resetStorageOwnerForTest();
    scriptRefresh(refresh204);
    scriptSession(() => sessionFull());
    rememberOwner();
  });
  afterEach(async () => {
    window.history.replaceState(null, "", "/");
    resetStorageOwnerForTest();
    await teardownConfirmEnv();
  });

  it.each([
    { width: 1440, state: "with nothing open", original: base.nothingOpen, open: false, pick: false },
    { width: 1440, state: "with a letter open", original: escapeBeside(base.letterOpen), open: true, pick: false },
    { width: 1440, state: "with a letter and two rows picked", original: escapeBeside(base.letterOpenRowsPicked), open: true, pick: true },
    { width: 390, state: "with nothing open", original: base.nothingOpenNarrow, open: false, pick: false },
    { width: 390, state: "with a letter over the list", original: base.letterOpenNarrow, open: true, pick: false },
  ])("binds the switch keys at $width $state", async ({ width, original, open, pick }) => {
    sized(width, 900);
    await seatLetters();
    if (open) {
      await act(async () => { rows()[pick ? 1 : 0]!.click(); });
      await tick(200);
      expect(letter()).not.toBeNull();
    }
    if (pick) {
      await act(async () => { rows()[1]!.focus(); });
      await key("x");
      await tick(100);
      expect(pickedRows()).toBe(1);
      const selected = window.location.hash;
      await key("j");
      await tick(100);
      expect(window.location.hash).not.toBe(selected);
      await key("x");
      await tick(100);
      expect(pickedRows()).toBe(2);
    }

    expectSwitchTable(original, width === 390 && open, pick);

    if (pick) {
      await key("s");
      await tick(50);
      expect(screen.getByRole("dialog", { name: /screen to/i })).toBeTruthy();
      await key("Escape");
      await tick(50);
      expect(pickedRows()).toBe(2);
      await key("Escape");
      await tick(50);
      expect(pickedRows()).toBe(0);
      expect(letter()).not.toBeNull();
    }
    if (open) {
      await key("Escape");
      await tick(50);
      expect(letter()).toBeNull();
    }
  }, 60_000);

  it("binds the switch keys at 390 with a letter over two picked rows", async () => {
    sized(390, 844);
    await seatLetters();
    await key("j");
    await tick(50);
    await key("x");
    await tick(50);
    expect(pickedRows()).toBe(1);
    await key("j");
    await key("x");
    await tick(100);
    expect(pickedRows()).toBe(2);
    await key("Enter");
    await tick(150);
    expect(letter()).not.toBeNull();
    expect(pickedRows()).toBe(2);

    // The old shell snapshot took the same path: pick from the list, then enter the current letter.
    expectSwitchTable(compactSelection, true, true);

    await key("s");
    await tick(50);
    expect(screen.getByRole("dialog", { name: /screen to/i })).toBeTruthy();
    await key("Escape");
    await tick(50);
    expect(pickedRows()).toBe(2);
    expect(letter()).not.toBeNull();

    await key("Escape");
    await tick(100);
    expect(letter()).toBeNull();
    expect(pickedRows()).toBe(2);
    await key("Escape");
    await tick(100);
    expect(pickedRows()).toBe(0);
  }, 60_000);

  it.each([1440, 390])("opens the current letter's sender screening at %i", async (width) => {
    sized(width, 900);
    const first = await syncPage("First").json();
    const second = await syncPage("Second").json();
    const creates = [first, second].flatMap((page, position) => page.changes.creates.map((entry: {
      type: string; entity: Record<string, unknown>;
    }) => entry.type === "message" ? {
      ...entry,
      entity: {
        ...entry.entity,
        threadId: "conversation",
        date: position === 0 ? "2026-09-01T10:00:00.000Z" : "2026-09-02T10:00:00.000Z",
        unread: false,
      },
    } : entry)).map((entry, index) => ({ ...entry, seq: index + 1 }));
    scriptSync(() => Response.json({ ...first, changes: { ...first.changes, creates } }));
    window.location.hash = "#/ohbox/m/m_Second";
    await mountCloudShell();
    await tick(2500);

    const earlier = screen.getByRole("button", { name: (name, node) => node.matches("button") && /^Sender m_First\b/.test(name) });
    const sender = screen.getByRole("button", { name: (name, node) => node.matches("button") && /^Sender m_Second\b/.test(name) });
    expect(earlier.compareDocumentPosition(sender) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const filings = () => vi.mocked(globalThis.fetch).mock.calls.filter(([input, request]) =>
      request?.method === "POST" && /\/(?:rules|screener\/[^/]+|messages\/[^/]+\/move)$/.test(String(input)));
    const before = filings().length;
    await key("s");
    await tick(50);
    expect(screen.getByRole("menu", { name: /goes to$/ })).toBeTruthy();
    expect(filings()).toHaveLength(before);
    await key("s");
    await tick(50);
    const dialog = () => screen.queryByRole("dialog", { name: "Options for Sender m_Second" });
    expect(dialog()).not.toBeNull();
    const screening = within(screen.getByRole("toolbar", { name: "Actions" })).getByRole("button", { name: / goes to(?: |$)/ });
    expect(screening.getAttribute("aria-expanded")).toBe("true");
    expect(earlier.getAttribute("aria-expanded")).toBe("false");
    expect(filings()).toHaveLength(before);

    await key("Escape");
    await tick(50);
    expect(dialog()).toBeNull();
    expect(screening.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(screening);
  }, 60_000);

  it.each([1440, 390])("opens, reads and closes keyboard help at %i", async (width) => {
    sized(width, 900);
    await seatLetters();

    await key("?");
    await tick(50);
    const sheet = keySheet();
    if (width === 390) {
      expect(sheet).toBeNull();
    } else {
      expect(sheet).not.toBeNull();
      expect(within(sheet!).getByText(en.shortcuts.compose)).toBeTruthy();
      expect(within(sheet!).getByText(en.shortcuts.undo)).toBeTruthy();
      expect(within(sheet!).getByText(en.shortcuts.goOhbox)).toBeTruthy();
      expect(within(sheet!).getByText(en.shortcuts.searchList)).toBeTruthy();
      expect(sheet!.contains(document.activeElement)).toBe(true);

      await key("?");
      await tick(50);
      expect(keySheet()).toBeNull();
    }
    expect(window.location.hash).toBe("#/ohbox");

    await key("z");
    await tick(50);
    expect(document.body.textContent).toContain(nothingToUndo);
    await key("p");
    await tick(50);
    expect(vi.mocked(globalThis.fetch).mock.calls.filter(([input, request]) =>
      String(input).endsWith("/sync/pull") && request?.method === "POST",
    )).toHaveLength(1);
    await key("g");
    await key(",");
    await tick(100);
    expect(window.location.hash).toBe("#/settings");
    await key("g");
    await key("o");
    await tick(100);
    expect(window.location.hash).toBe("#/ohbox");
    expect(rows()).toHaveLength(4);
    await key("c");
    await tick(100);
    expect(window.location.hash).toMatch(/^#\/compose/);
  }, 60_000);
});
