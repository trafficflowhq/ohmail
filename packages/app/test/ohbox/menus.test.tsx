/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutPlan } from "../../src/frame/contract.js";
import { at, DESKTOP, msg, NONE, ohbox, PHONE } from "./ohbox-world.js";
import { wideWindow } from "./setup.js";

beforeEach(wideWindow);
afterEach(cleanup);

const two = () => [
  msg({ id: "a", subject: "One", date: at(10) }),
  msg({ id: "b", subject: "Two", date: at(9) }),
];

const TABLET: LayoutPlan = { ...PHONE, size: "medium", device: "fold", rail: "icons", columns: 2 };
const NARROW: LayoutPlan = { ...DESKTOP, size: "medium", device: "fold", rail: "icons", handles: false };

const isOff = (control: HTMLElement) =>
  control.hasAttribute("disabled") || control.getAttribute("aria-disabled") === "true";

/** On a phone and a tablet under a finger the two actions stand in the list's menu. */
describe.each([
  ["a phone", PHONE],
  ["a tablet under a finger", TABLET],
])("the list's menu on %s", (_, plan) => {
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Ohbox actions" }));

  it("holds both, and the head has neither as a button", () => {
    const world = ohbox({ newForYou: two() }, { plan });
    expect(screen.queryByRole("button", { name: /^Mark all/ })).toBeNull();
    open();
    fireEvent.click(screen.getByRole("menuitem", { name: /Pull new mail/ }));
    expect(world.said.pulled).toBe(1);
    open();
    fireEvent.click(screen.getByRole("menuitem", { name: /Mark all read/ }));
    expect(world.said.markedAll).toEqual([["a", "b"]]);
  });

  it("prints no count of unread mail before the Ohbox may state one, and its verb stands", () => {
    const world = ohbox({ newForYou: two(), settled: false, owed: true }, { plan });
    open();
    const all = screen.getByRole("menuitem", { name: /Mark all read/ });
    expect(all.textContent, "a count while the first sync is still owed").not.toMatch(/\d/);
    expect(isOff(all)).toBe(false);
    fireEvent.click(all);
    expect(world.said.markedAll).toEqual([["a", "b"]]);
    cleanup();
    ohbox({ newForYou: two() }, { plan });
    open();
    expect(screen.getByRole("menuitem", { name: /Mark all read/ }).textContent).toContain("2");
  });

  it("keeps Mark all read off with nothing unread, and has no Pull where the host cannot pull", () => {
    ohbox({ previouslySeen: [msg({ id: "r", unread: false })] }, { plan, side: { pull: NONE } });
    open();
    expect(screen.queryByRole("menuitem", { name: /Pull new mail/ })).toBeNull();
    expect(isOff(screen.getByRole("menuitem", { name: /Mark all read/ }))).toBe(true);
  });
});

/** In a window the head shows them itself, and no menu stands before them. */
describe.each([
  ["a wide window", DESKTOP],
  ["a narrow window", NARROW],
])("the list's head in %s", (_, plan) => {
  it("pulls new mail and marks all read, each in one press", () => {
    const world = ohbox({ newForYou: two() }, { plan });
    expect(screen.queryByRole("button", { name: "Ohbox actions" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pull new mail" }));
    expect(world.said.pulled).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Mark all 2 unread messages read" }));
    expect(world.said.markedAll).toEqual([["a", "b"]]);
  });

  it("names no count of unread mail before the Ohbox may state one, and its verb stands", () => {
    const world = ohbox({ newForYou: two(), settled: false, owed: true }, { plan });
    const all = screen.getByRole("button", { name: "Mark all read" });
    expect(all.dataset.tip).toBe("Mark all read");
    expect(isOff(all)).toBe(false);
    fireEvent.click(all);
    expect(world.said.markedAll).toEqual([["a", "b"]]);
  });

  it("keeps Mark all read off with nothing unread and says so, and has no Pull where the host cannot pull", () => {
    const world = ohbox(
      { previouslySeen: [msg({ id: "r", unread: false })] },
      { plan, side: { pull: NONE }, lang: "de" },
    );
    expect(screen.queryByRole("button", { name: "Neue Mails abrufen" })).toBeNull();
    const all = screen.getByRole("button", { name: "Alles als gelesen markieren" });
    expect(isOff(all)).toBe(true);
    expect(all.dataset.tip).toBe("Alles als gelesen markieren · Keine ungelesenen Mails");
    fireEvent.click(all);
    expect(world.said.markedAll).toEqual([]);
  });

  it("takes no second press while a pull runs, and leads to a mailbox that could not be checked", () => {
    const run = vi.fn();
    const world = ohbox({ newForYou: two() }, { plan, side: { pull: { busy: true, run } } });
    const pull = screen.getByRole("button", { name: "Pull new mail" });
    expect(pull.getAttribute("aria-busy")).toBe("true");
    expect(pull.dataset.tip).toBe("Pull new mail · Checking…");
    fireEvent.click(pull);
    expect(run).not.toHaveBeenCalled();
    const refresh = pull.querySelector("svg")!.innerHTML;
    world.again({}, { pull: { busy: false, result: { key: "pullMailboxFailed", mailboxId: "mb" }, run } });
    const failed = screen.getByRole("button", { name: "Couldn’t check · Open Mailboxes" });
    expect(failed.querySelector("svg")!.innerHTML).not.toBe(refresh);
    fireEvent.click(failed);
    expect(run).not.toHaveBeenCalled();
    expect(world.address.writes[0]?.next).toBe("#/settings/mailboxes?mailbox=mb");
  });
});

describe("the menus", () => {
  it("the row's menu opens where it was asked and runs the row's own verbs", () => {
    const world = ohbox({ newForYou: two() });
    fireEvent.contextMenu(screen.getByRole("button", { name: "b: Two" }), { clientX: 30, clientY: 40 });
    fireEvent.click(screen.getByRole("menuitem", { name: /Done/ }));
    /* The row's read goes out with its Undo, as every act on a letter does: one bulk read of its letters. */
    expect(world.said.bulk).toEqual([{ action: "read", ids: ["b"] }]);
    fireEvent.contextMenu(screen.getByRole("button", { name: "a: One" }), { clientX: 30, clientY: 20 });
    fireEvent.click(screen.getByRole("menuitem", { name: /Select/ }));
    expect(screen.getByRole("button", { name: "a: One" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("the row's menu runs a verb on the letter the row opens on", () => {
    const acted: Array<[string, string]> = [];
    ohbox({
      newForYou: two(),
      onAction: (a, m) => {
        acted.push([a, m.id]);
      },
    });
    fireEvent.contextMenu(screen.getByRole("button", { name: "b: Two" }), { clientX: 30, clientY: 40 });
    fireEvent.click(screen.getByRole("menuitem", { name: /Later/ }));
    fireEvent.contextMenu(screen.getByRole("button", { name: "a: One" }), { clientX: 30, clientY: 20 });
    fireEvent.click(screen.getByRole("menuitem", { name: /Reply/ }));
    expect(acted).toEqual([
      ["later", "b"],
      ["reply", "a"],
    ]);
  });
});
