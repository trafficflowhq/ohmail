/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createQuickStore, forgetQuick, QuickScope } from "@ohmail/app-logic/lists/quick-find";
import { displayTime } from "@ohmail/app-logic/text/format";
import { TextProvider } from "../../src/text/index.js";
import shared from "../../messages/shared.en.json" with { type: "json" };
import { focusQuickField, QuickFind } from "../../src/place-list/QuickFind.js";
import { at, msg, ohbox, PHONE } from "../ohbox/ohbox-world.js";
import { wideWindow } from "../ohbox/setup.js";

beforeEach(wideWindow);
afterEach(() => {
  cleanup();
  forgetQuick();
});

const rows = () => ({
  newForYou: [
    msg({ id: "a", from: "Giulia Rossi", subject: "Re: Glaze order", date: at(10) }),
    msg({ id: "b", from: "Petra Wyss", subject: "Your talk is on the programme", date: at(9) }),
  ],
  previouslySeen: [
    msg({ id: "c", from: "Nadja Lehner", subject: "Glaze evening", unread: false, date: at(8) }),
  ],
});
const names = () =>
  screen
    .queryAllByRole("button")
    .filter((button) => button.matches(".oh-row-open"))
    .map((o) => o.getAttribute("aria-label"));
const field = () => screen.getByRole("textbox", { name: "Search the Ohbox" });
const type = (words: string) => fireEvent.change(field(), { target: { value: words } });

/** A letter of the rest of the mail, as this device's index answers it. */
const news = {
  ...msg({ id: "n", from: "Atelier Erdton", subject: "Glaze & Fire workshop", folder: "ohmail/Reads" }),
};
const engine = {
  search: (q: string) => ({
    items: q.toLowerCase().includes("glaze")
      ? [
          { message: news, score: 1, matches: [] },
          { message: rows().newForYou[0], score: 1, matches: [] },
        ]
      : [],
    similar: [],
  }),
  serverSearchAvailable: () => false,
  resetStorePages: () => undefined,
  subscribe: () => () => undefined,
  searchIndexRevision: () => 0,
};

/** A day this summer at nine, as the mirror dates a letter. */
const day = (month: number, date: number) => new Date(Date.UTC(2026, month - 1, date, 9)).toISOString();
/** Two letters of the rest of the mail, the older one first as the index's relevance may give them. */
const older = msg({
  id: "o",
  from: "Raffaele Carmine",
  subject: "Glaze migration",
  folder: "ohmail/Reads",
  date: day(7, 7),
});
const newer = msg({
  id: "w",
  from: "Jonas Brenner",
  subject: "Glaze allowlist",
  folder: "Sent",
  date: day(8, 11),
});
const outside = {
  ...engine,
  search: (q: string) => ({
    items: q.toLowerCase().includes("glaze")
      ? [older, newer].map((message) => ({ message, score: 1, matches: [] }))
      : [],
    similar: [],
  }),
};

/** A key as the browser sends it, outside React's test batching: what runs inside the keystroke is what is seen. */
async function keystroke(words: string) {
  const was = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  try {
    /* As the browser types: the value set past React's own tracker, then the input event, no test wrapper around it. */
    const box = field() as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, words);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    /* The keystroke's own render is done within its microtasks. */
    await Promise.resolve();
    await Promise.resolve();
    return { value: (field() as HTMLInputElement).value, rows: names() };
  } finally {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = was;
  }
}

describe("typing in a list's own field stays instant", () => {
  it("keeps each phone keystroke before the field subscription is live, then follows clears and account changes", async () => {
    const store = createQuickStore();
    let ready = false;
    const starting = {
      ...store,
      subscribeField: (follow: () => void) =>
        store.subscribeField(() => {
          if (ready) follow();
        }),
    };
    const search = (account: typeof store) => (
      <TextProvider locale="en" timeZone="UTC" messages={shared}>
        <QuickScope.Provider value={account}>
          <QuickFind place="ohbox" phone matched={0} elsewhere={0} />
        </QuickScope.Provider>
      </TextProvider>
    );
    const view = render(search(starting));
    const input = () => field() as HTMLInputElement;
    for (const letter of "Größe") {
      const next = input().value + letter;
      const seen = await keystroke(next);
      expect(store.quickTypedOf("ohbox")).toBe(next);
      expect(seen.value).toBe(next);
    }
    ready = true;
    await waitFor(() => expect(store.quickStateOf("ohbox").words).toBe("Größe"));
    act(() => store.forgetQuick());
    expect(input().value).toBe("");
    type("winter");
    expect(input().value).toBe("winter");
    view.rerender(search(createQuickStore()));
    expect(input().value).toBe("");
  });

  it("the key shows in the field before the list narrows: the list follows, the keystroke never waits for it", async () => {
    ohbox(rows());
    const seen = await keystroke("petra");
    expect(seen.value).toBe("petra");
    /* The narrowing is not done inside the keystroke. */
    expect(seen.rows).toHaveLength(3);
    await waitFor(() => expect(names()).toEqual(["Petra Wyss: Your talk is on the programme"]));
  });

  it("the newest words win: rows of words typed before never come back", async () => {
    ohbox(rows());
    await keystroke("g");
    await keystroke("gl");
    await keystroke("glaze");
    await keystroke("petra");
    await waitFor(() => expect(names()).toEqual(["Petra Wyss: Your talk is on the programme"]));
    await new Promise((settle) => setTimeout(settle, 30));
    expect(names()).toEqual(["Petra Wyss: Your talk is on the programme"]);
    expect((field() as HTMLInputElement).value).toBe("petra");
  });

  it("Enter right after typing widens the words in the field, not the ones the list had", async () => {
    ohbox(rows(), { engine });
    await keystroke("gla");
    await keystroke("glaze");
    act(() => {
      fireEvent.keyDown(field(), { key: "Enter" });
    });
    expect(screen.getByRole("list", { name: "Elsewhere" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Search with filters" })).toBeTruthy();
  });
});

describe("Elsewhere", () => {
  const elsewhereRows = () =>
    within(screen.getByRole("list", { name: "Elsewhere" })).getAllByRole("listitem");

  it("shows the newest first, each with its date where every row has it, and its place quietly by the name", () => {
    ohbox(rows(), { engine: outside });
    type("glaze");
    fireEvent.keyDown(field(), { key: "Enter" });
    const [first, second] = elsewhereRows();
    expect(within(first!).getByText("Glaze allowlist")).toBeTruthy();
    expect(within(second!).getByText("Glaze migration")).toBeTruthy();
    const now = new Date();
    for (const [row, m] of [
      [first!, newer],
      [second!, older],
    ] as const) {
      const line = row.querySelector(".oh-row-first")!;
      const when = line.querySelector("time");
      expect(when?.textContent).toBe(displayTime(m, now));
      expect(when?.textContent).not.toBe("");
      /* The date ends line one; the place stands by the name, in the address's quiet words. */
      expect(line.lastElementChild).toBe(when);
      const place = line.querySelector(".oh-row-who + .oh-row-address");
      expect(place?.textContent).toBe(m === newer ? "Sent" : "News");
    }
  });
});

describe("Elsewhere while this device's index is still being built", () => {
  it("fills in once the index is built, without asking again", async () => {
    let built = false;
    let revision = 0;
    const listeners = new Set<() => void>();
    const building = {
      ...outside,
      search: (q: string) => (built ? outside.search(q) : { items: [], similar: [], indexing: true }),
      subscribe: (tell: () => void) => {
        listeners.add(tell);
        return () => listeners.delete(tell);
      },
      searchIndexRevision: () => revision,
    };
    ohbox(rows(), { engine: building });
    type("glaze");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(screen.queryByRole("list", { name: "Elsewhere" })).toBeNull();
    act(() => {
      built = true;
      revision += 1;
      for (const tell of listeners) tell();
    });
    const elsewhere = await screen.findByRole("list", { name: "Elsewhere" });
    expect(within(elsewhere).getAllByRole("listitem")).toHaveLength(2);
  });
});

describe("a list's own field", () => {
  it("stands under the list's title, named for the list, and takes no keys by itself", () => {
    ohbox(rows());
    expect(field().getAttribute("placeholder")).toBe("Search the Ohbox");
    expect(field().getAttribute("aria-keyshortcuts")).toBe("/");
    expect(field().getAttribute("enterkeyhint")).toBe("search");
    expect(field().hasAttribute("aria-controls")).toBe(false);
    expect(document.activeElement).not.toBe(field());
  });

  it("filters the list on every key, by sender, subject and preview", () => {
    ohbox(rows());
    type("glaze");
    expect(names()).toEqual(["Giulia Rossi: Re: Glaze order", "Nadja Lehner: Glaze evening"]);
    type("petra");
    expect(names()).toEqual(["Petra Wyss: Your talk is on the programme"]);
    type("rossi glaze");
    expect(names()).toEqual(["Giulia Rossi: Re: Glaze order"]);
    type("");
    expect(names()).toHaveLength(3);
  });

  it("says in one sentence when nothing matches", () => {
    ohbox(rows());
    type("xyz");
    expect(names()).toEqual([]);
    expect(screen.getByText("Nothing in the Ohbox matches “xyz”.")).toBeTruthy();
  });

  it("offers the whole mail with the Enter key's hint while the field has the caret", () => {
    ohbox(rows());
    field().focus();
    type("glaze");
    const line = screen.getByRole("button", { name: /Search all mail for “glaze”/ });
    expect(line.getAttribute("aria-keyshortcuts")).toBe("Enter");
    expect(field().getAttribute("aria-controls")).toBe(line.id);
    expect(line.querySelector("kbd")?.textContent).toBe("↵");
  });

  it("first Enter keeps the list's matches on top and adds Elsewhere under them", () => {
    ohbox(rows(), { engine });
    type("glaze");
    fireEvent.keyDown(field(), { key: "Enter" });
    const elsewhere = screen.getByRole("list", { name: "Elsewhere" });
    /* The Ohbox's own letter is not said twice. */
    expect(within(elsewhere).getAllByRole("listitem")).toHaveLength(1);
    expect(within(elsewhere).getByText("Glaze & Fire workshop")).toBeTruthy();
    expect(names()).toContain("Giulia Rossi: Re: Glaze order");
    expect(screen.getByRole("button", { name: "Search with filters" })).toBeTruthy();
  });

  it("second Enter opens Search with the words", () => {
    const world = ohbox(rows(), { engine });
    type("glaze");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(world.address.read()).toBe("#/ohbox");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(world.address.writes.map((w) => w.next)).toContainEqual(
      expect.stringMatching(/^#\/search\?q=glaze/),
    );
  });

  it("Escape clears the words and the whole list comes back", () => {
    ohbox(rows());
    type("petra");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect((field() as HTMLInputElement).value).toBe("");
    expect(names()).toHaveLength(3);
  });

  it("composition keeps Ohbox words", () => {
    ohbox(rows());
    type("petra");
    expect((field() as HTMLInputElement).value).toBe("petra");
    expect(names()).toHaveLength(1);
    /* Escape that ends an input method's turn is not a clear: the words stay. */
    expect(fireEvent.keyDown(field(), { key: "Escape", isComposing: true })).toBe(true);
    expect((field() as HTMLInputElement).value).toBe("petra");
    expect(names()).toHaveLength(1);
    expect(fireEvent.keyDown(field(), { key: "Escape", keyCode: 229 })).toBe(true);
    expect((field() as HTMLInputElement).value).toBe("petra");
    expect(names()).toHaveLength(1);
    expect(fireEvent.keyDown(field(), { key: "Escape" })).toBe(false);
    expect((field() as HTMLInputElement).value).toBe("");
    expect(names()).toHaveLength(3);
  });

  it("ArrowDown goes from the field to the first result", () => {
    ohbox(rows());
    field().focus();
    type("petra");
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Petra Wyss: Your talk is on the programme",
    );
  });

  it("ArrowDown reaches a letter that is only elsewhere, the arrows walk on, and Enter opens it", () => {
    const world = ohbox({ newForYou: [], previouslySeen: [] }, { engine: outside });
    field().focus();
    type("glaze");
    act(() => {
      fireEvent.keyDown(field(), { key: "Enter" });
    });
    const [first, second] = within(screen.getByRole("list", { name: "Elsewhere" })).getAllByRole("button");
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);
    /* The last one keeps the key: the list above has no say in it. */
    expect(fireEvent.keyDown(second!, { key: "ArrowDown" })).toBe(false);
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first!, { key: "Enter" });
    expect(world.address.writes.map((w) => w.next)).toContainEqual(
      expect.stringMatching(/^#\/search\/.*glaze/),
    );
  });

  it("on a phone the keyboard's search key widens in place and draws no key glyph", () => {
    ohbox(rows(), { engine, plan: PHONE });
    field().focus();
    type("glaze");
    expect(screen.getByRole("button", { name: /Search all mail/ }).querySelector("kbd")).toBeNull();
    act(() => {
      fireEvent.keyDown(field(), { key: "Enter" });
    });
    expect(screen.getByRole("list", { name: "Elsewhere" })).toBeTruthy();
  });

  it("/ puts the caret in the list's field and selects what is in it", () => {
    ohbox(rows());
    type("glaze");
    (document.body as HTMLElement).focus();
    expect(focusQuickField()).toBe(true);
    const box = field() as HTMLInputElement;
    expect(document.activeElement).toBe(box);
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, 5]);
  });

  it("/ finds no field where no list stands", () => {
    expect(focusQuickField()).toBe(false);
  });
});

it("activating the Search all mail button opens Search with the current words", () => {
  const world = ohbox(rows(), { engine });
  type("glaze");
  fireEvent.click(screen.getByRole("button", { name: /Search all mail/ }));
  expect(world.address.writes.map((w) => w.next)).toContainEqual(
    expect.stringMatching(/^#\/search\?q=glaze/),
  );
});

it("filtering a recently acted-on row is not a removal by that action", () => {
  const moves: (string | null)[] = [];
  const lastActed = { current: { id: "b", at: Date.now() } };
  ohbox({ ...rows(), selectedId: "b", lastActed, onSelect: (id) => moves.push(id) });
  type("glaze");
  expect(names()).toHaveLength(2);
  expect(moves).toEqual([]);
  type("");
  expect(screen.getByRole("button", { name: /Petra/, current: true })).toBeTruthy();
});

it("filters a list on a phone without keeping its last cursor in the results", () => {
  ohbox({ ...rows(), selectedId: "b" }, { plan: PHONE });
  type("glaze");
  expect(names()).toHaveLength(2);
  expect(screen.queryByRole("button", { name: /Petra/ })).toBeNull();
  fireEvent.keyDown(field(), { key: "Escape" });
  expect(screen.getByRole("button", { name: /Petra/, current: true })).toBeTruthy();
});

it("points to the wider search only while that button exists", () => {
  ohbox(rows());
  expect(field().hasAttribute("aria-controls")).toBe(false);
  type("glaze");
  expect(document.getElementById(field().getAttribute("aria-controls")!)).toBe(
    document.querySelector("button.pl-quick-on"),
  );
  expect(document.querySelector("button.pl-quick-on")).not.toBeNull();
  type("");
  expect(field().hasAttribute("aria-controls")).toBe(false);
});
