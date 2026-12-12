/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { OhmailEngine, type EngineAdapter } from "@ohmail/client-engine";
import { DEMO_NOW, FixturesAdapter } from "@ohmail/testing/adapter";
import { enterSearchRoute, findSearchField, RegisteredSearch, searchField } from "./search-registered-fixture";
import { at, msg, ohbox } from "../../../packages/app/test/ohbox/ohbox-world.js";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { letter, page, search, wideWindow } from "./search-screen/search-world.js";

/**
 * TYPING IN SEARCH NEVER WAITS FOR THE SEARCH: the key is in the field within the keystroke, and the index, the store
 * and the list follow it as soon as the keys leave room. Measured before this on a phone-speed CPU: a key in Search
 * waited 136 ms at the median, up to 700 ms, because each key searched and drew the whole list before the field
 * could show it.
 */
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

let host: HTMLDivElement;
let root: Root;
let leaveSearch: () => void;

beforeEach(() => {
  leaveSearch = enterSearchRoute();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  cleanup();
  root.unmount();
  host.remove();
  leaveSearch();
});

/** A key as the browser sends it: the value past React's own tracker, then the input event, nothing around it. */
async function keystroke(words: string, box = searchField(host) as HTMLInputElement) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, words);
  box.dispatchEvent(new Event("input", { bubbles: true }));
  /* The keystroke's own render is done within its microtasks. */
  await Promise.resolve();
  await Promise.resolve();
}
/** Result rows whose words hold this (a match is marked inside the subject, so the row's whole text is read). */
const subjects = (word: RegExp) =>
  [...host.querySelectorAll("[role=option], [role=listitem]")].filter((row) => word.test(row.textContent ?? ""))
    .length;

describe("typing in Search", () => {
  it("shows the key in the field before the results follow, and the newest words win", async () => {
    const engine = new OhmailEngine({ adapter: new FixturesAdapter(), now: () => DEMO_NOW });
    await engine.start();
    root.render(<RegisteredSearch engine={engine} now={DEMO_NOW} />);
    await findSearchField(host);
    await keystroke("glaze");
    expect((searchField(host) as HTMLInputElement).value).toBe("glaze");
    /* The search is not done inside the keystroke. */
    expect(subjects(/Glaze order/)).toBe(0);
    await waitFor(() => expect(subjects(/Glaze order/)).toBeGreaterThan(0));
    await keystroke("gla");
    await keystroke("glaze ord");
    await keystroke("kiln");
    expect((searchField(host) as HTMLInputElement).value).toBe("kiln");
    await waitFor(() => expect(subjects(/Glaze order/)).toBe(0));
    await new Promise((settle) => setTimeout(settle, 50));
    expect(subjects(/Glaze order/)).toBe(0);
    expect((searchField(host) as HTMLInputElement).value).toBe("kiln");
  });
});

describe("keys pressed while Search results are catching up", () => {
  const sender = letter({ id: "kiln", subject: "Kiln booking", from: "Ben Arnold", address: "ben@example.invalid" });
  const press = (box: HTMLInputElement, key: string) =>
    box.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

  beforeEach(wideWindow);

  it("Enter accepts the person named by the operator in the field", async () => {
    await search([sender], {
      store: page([sender]),
      side: {
        people: () => [
          { address: sender.from.address, name: "Ben Arnold", count: 1, lastAt: 0, evidence: "they_wrote" },
        ],
      },
      searchBy: "people",
    });
    const box = screen.getByRole<HTMLInputElement>("textbox", { name: "Search" });
    box.focus();
    await keystroke("from:ben", box);
    expect(box.value).toBe("from:ben");
    press(box, "Enter");
    await screen.findByRole("button", { name: "Remove Ben Arnold" });
    expect(box.value).toBe("");
  });

  it("Escape clears the new query and stays in Search", async () => {
    const world = await search([sender], { store: page([sender]), searchBy: "people" });
    const box = screen.getByRole<HTMLInputElement>("textbox", { name: "Search" });
    box.focus();
    await keystroke("kiln", box);
    expect(box.value).toBe("kiln");
    press(box, "Escape");
    await waitFor(() => expect({ query: box.value, exits: world.said.exits }).toEqual({ query: "", exits: 0 }));
  });
});

describe("widening a list search", () => {
  beforeEach(wideWindow);
  afterEach(forgetQuick);

  it("finds archived matches past multiple pages of letters already in the Ohbox", async () => {
    const held = Array.from({ length: 105 }, (_, i) =>
      msg({
        id: `held-${i}`,
        subject: `Glaze sample ${i}`,
        date: at(11 - Math.floor(i / 60), 59 - (i % 60)),
      }),
    );
    const archived = msg({
      id: "archive",
      subject: "Glaze archived receipt",
      folder: "Archive",
      date: at(8),
    });
    const matches = [...held, archived];
    const pageStarts: number[] = [];
    const adapter: EngineAdapter = {
      async searchServer(_query, opts) {
        const start = Number(opts.cursor ?? 0);
        if (opts.parts === "page") pageStarts.push(start);
        return {
          items: matches.slice(start, start + 50),
          total: matches.length,
          totalExact: true,
          tier: "exact",
          nextCursor: start + 50 < matches.length ? String(start + 50) : null,
          ms: 1,
        };
      },
    } as EngineAdapter;
    const paged = new OhmailEngine({ adapter });
    ohbox(
      { newForYou: held },
      {
        engine: {
            search: paged.search.bind(paged),
        subscribe: paged.subscribe.bind(paged),
        searchIndexRevision: paged.searchIndexRevision.bind(paged),
          serverSearchAvailable: paged.serverSearchAvailable.bind(paged),
          resetStorePages: paged.resetStorePages.bind(paged),
          pageSearch: paged.pageSearch.bind(paged),
          storePagesRevision: paged.storePagesRevision.bind(paged),
          searchServer: paged.searchServer.bind(paged),
          warmSearch: paged.warmSearch.bind(paged),
          peekSearchPage: paged.peekSearchPage.bind(paged),
          storePageRow: paged.storePageRow.bind(paged),
        },
      },
    );
    const field = screen.getByRole("textbox", { name: "Search the Ohbox" });
    fireEvent.change(field, { target: { value: "glaze" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(pageStarts).toContain(0));
    await screen.findByText(archived.subject);
    expect(pageStarts).toEqual([0, 50, 100]);
    const results = screen.getByRole("list", { name: "Elsewhere" });
    expect(within(results).getAllByRole("listitem")).toHaveLength(1);
    expect(within(results).getByText(archived.subject)).toBeTruthy();
  });
});
