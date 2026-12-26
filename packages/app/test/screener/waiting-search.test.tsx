/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { modelOf, mountPlace, sender } from "./screener-world.js";

afterEach(() => {
  cleanup();
  forgetQuick();
});

const waiting = [
  sender("club", "Zürich Club", { ai: { dest: "reads", confidence: 0.9, rationale: "" } }),
  sender("ben", "Ben Kiln", { ai: { dest: "receipts", confidence: 0.9, rationale: "" } }),
  sender("ada", "Ada Pine"),
];
const queue = { waiting, waitingCount: waiting.length, suggestedCount: 2, spamAllCount: waiting.length };

it.each(["Zürich", "zurich"])("finds a waiting sender with the search term %s", (term) => {
  mountPlace(modelOf({ flushes: 0 }, queue), { lang: "de" });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: term } });
  expect(screen.getByRole("listitem").textContent).toContain("Zürich Club");
});

it("counts only the suggestions the filtered Apply button will file", () => {
  const applyAll = vi.fn();
  mountPlace(modelOf({ flushes: 0 }, { ...queue, applyAll }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Kiln" } });
  fireEvent.click(screen.getByRole("button", { name: /Apply 1/ }));
  expect(applyAll.mock.calls[0]?.[1].size).toBe(1);
});

it("shows the same spam count in the menu and the confirmation", () => {
  mountPlace(modelOf({ flushes: 0 }, queue));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Kiln" } });
  fireEvent.click(screen.getByRole("button", { name: "List" }));
  const item = screen.getByRole("menuitem", { name: "Mark all spam" });
  expect(item.textContent).toContain("1");
  fireEvent.click(item);
  expect(screen.getByRole("dialog").textContent).toContain("Mark 1 as spam");
});

it("offers no bulk decisions for an empty result", () => {
  mountPlace(modelOf({ flushes: 0 }, queue));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "absent" } });
  expect(screen.getByText(/Nothing in the Screener matches/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Apply|^List$/ })).toBeNull();
});

it("filters pending decisions and failed checks as well as waiting senders", () => {
  const decided = [{ sender: sender("zed", "Zed Oak"), decision: { holder: "Mac" } }];
  const failed = {
    id: "failed",
    from: { name: "Robin", address: "robin@example.invalid" },
    subject: "Schedule",
    time: "09:00",
    mailboxId: "box",
    own: false,
  };
  mountPlace(modelOf({ flushes: 0 }, { ...queue, decided: decided as never, failedAtGate: [failed] }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Kiln" } });
  const list = within(screen.getByRole("region", { name: "Messages" }));
  expect(
    list
      .getAllByRole("button")
      .filter((button) => button.matches(".oh-row-open"))
      .map((button) => button.parentElement!)
      .map((row) => row.textContent),
  ).toEqual([expect.stringContaining("Ben Kiln")]);
});

it("counts the matches in the group heading and keeps the section total", () => {
  mountPlace(modelOf({ flushes: 0 }, queue));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Kiln" } });
  expect(screen.getByRole("heading", { name: /All.*1/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Waiting 3" })).toBeTruthy();
});

function chooseNews() {
  fireEvent.click(screen.getByRole("button", { name: /All [23]/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /News/ }));
  expect(screen.getByRole("listitem").textContent).toContain("Zürich Club");
}

it.each(["", "letter"])(
  "applies just the visible suggestion after searching for %s and choosing News",
  (term) => {
    const applyAll = vi.fn();
    mountPlace(modelOf({ flushes: 0 }, { ...queue, applyAll }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: term } });
    chooseNews();
    const apply = screen.getByRole("button", { name: /Apply \d/ });
    expect(apply.getAttribute("aria-keyshortcuts")).toBe("Shift+A");
    fireEvent.click(apply);
    expect([...applyAll.mock.calls[0]?.[1].values()].flatMap((row) => row.ids)).toEqual(["club-1"]);
    expect(apply.textContent).toContain("Apply 1");
  },
);

it("confirms only the active group and never requests unsubscribe for a hidden sender", () => {
  const markAllSpam = vi.fn();
  const claims: string[] = [];
  mountPlace(
    modelOf(
      { flushes: 0 },
      {
        ...queue,
        markAllSpam,
        bulkUnsubscribeIds: (row) => {
          claims.push(row.id);
          return row.id === "ben" ? ["ben-1"] : [];
        },
      },
    ),
  );
  chooseNews();
  fireEvent.click(screen.getByRole("button", { name: "List" }));
  const spam = screen.getByRole("menuitem", { name: "Mark all spam" });
  const label = spam.textContent;
  fireEvent.click(spam);
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Mark as spam" }));
  expect([...markAllSpam.mock.calls[0]?.[2].values()].flatMap((row) => row.ids)).toEqual(["club-1"]);
  expect(claims).toEqual(["club"]);
  expect(label).toContain("1");
  expect(dialog.textContent).toContain("Mark 1 as spam");
});

it.each([
  ["en", "Your decision for Zed Oak is pending"],
  ["de", "Deine Entscheidung für Zed Oak steht noch aus"],
] as const)("names a pending decision in the %s heading", (lang, heading) => {
  const decided = [{ sender: sender("zed", "Zed Oak"), decision: { holder: "Mac" } }];
  mountPlace(modelOf({ flushes: 0 }, { ...queue, decided: decided as never }), { lang });
  fireEvent.click(screen.getByRole("button", { name: /^Zed Oak/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Zed" } });
  expect(screen.getByRole("heading", { name: new RegExp(heading) })).toBeTruthy();
});

const slots = () => [...document.querySelectorAll<HTMLElement>(".fr-list .oh-row-slot")];
const tickedRows = () =>
  slots()
    .filter((slot) => slot.querySelector('.oh-selection-circle[aria-pressed="true"]'))
    .map((slot) => slot.querySelector<HTMLElement>(".oh-row")!.dataset.id);
const press = (init: KeyboardEventInit, at: Element = document.body) => fireEvent.keyDown(at, init);
const pressNews = () =>
  fireEvent.click(
    within(screen.getByRole("toolbar", { name: "Selection" })).getByRole("button", { name: "News" }),
  );

it("Ctrl+A ticks the senders the words leave, and News is decided for those alone", () => {
  const applyAll = vi.fn();
  mountPlace(modelOf({ flushes: 0 }, { ...queue, applyAll }));
  const field = screen.getByRole("textbox");
  fireEvent.change(field, { target: { value: "n" } });
  press({ key: "a", ctrlKey: true }, field);
  expect(tickedRows()).toEqual([]);
  field.blur();
  press({ key: "a", ctrlKey: true });
  expect(tickedRows()).toEqual(["ben", "ada"]);
  press({ key: "a", ctrlKey: true, repeat: true });
  expect(tickedRows()).toEqual(["ben", "ada"]);
  pressNews();
  expect([...applyAll.mock.calls[0]![1].keys()]).toEqual(["ben@ben.example", "ada@ada.example"]);
  expect(applyAll.mock.calls[0]![2]).toBe(true);
  /* The words let go: a sender they hid is not ticked again. */
  fireEvent.change(field, { target: { value: "Ada" } });
  fireEvent.change(field, { target: { value: "" } });
  expect(tickedRows()).toEqual(["ada"]);
  field.blur();
  press({ key: "Escape" });
  expect(tickedRows()).toEqual([]);
});

it("Ctrl+A reaches the senders scrolled out of the window and none that is decided already", () => {
  const applyAll = vi.fn();
  const many = Array.from({ length: 300 }, (_, at) => sender(`s${at}`, `Sender ${at}`));
  mountPlace(
    modelOf({ flushes: 0 }, { waiting: many, waitingCount: 300, applyAll, isExiting: (id) => id === "s1" }),
  );
  press({ key: "a", ctrlKey: true });
  expect(slots().length).toBeLessThan(300);
  pressNews();
  const decided = [...applyAll.mock.calls[0]![1].keys()];
  expect(decided).toHaveLength(299);
  expect(decided).not.toContain("s1@s1.example");
  press({ key: "a", ctrlKey: true });
  expect(tickedRows()).toEqual([]);
});

it("Shift and an arrow tick from the open sender and take the reader along, on a computer", () => {
  mountPlace(modelOf({ flushes: 0 }, queue));
  press({ key: "ArrowDown", shiftKey: true });
  expect(tickedRows()).toEqual(["club", "ben"]);
  press({ key: "j", shiftKey: true });
  expect(tickedRows()).toEqual(["club", "ben", "ada"]);
  expect(document.querySelector(".oh-row[data-open]")?.getAttribute("data-id")).toBe("ada");
  press({ key: "ArrowUp", shiftKey: true });
  expect(tickedRows()).toEqual(["club", "ben", "ada"]);
});

it("a keyboard on the phone walks its range on without opening a sender", () => {
  mountPlace(modelOf({ flushes: 0 }, queue), { room: "phone" });
  press({ key: "ArrowDown", shiftKey: true });
  expect(tickedRows()).toEqual(["club"]);
  press({ key: "ArrowDown", shiftKey: true });
  expect(tickedRows()).toEqual(["club", "ben"]);
  press({ key: "ArrowDown", shiftKey: true });
  press({ key: "ArrowDown", shiftKey: true });
  expect(tickedRows()).toEqual(["club", "ben", "ada"]);
  expect(document.querySelector("[data-screener-list]")).toBeTruthy();
});

it("a sender's circle says that it ticks the sender, in both languages", () => {
  for (const [lang, name] of [
    ["en", "Select the sender"],
    ["de", "Absender auswählen"],
  ] as const) {
    mountPlace(modelOf({ flushes: 0 }, queue), { lang });
    expect(screen.getAllByRole("button", { name })).toHaveLength(3);
    cleanup();
  }
});
