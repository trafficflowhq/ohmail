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
