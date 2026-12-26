/** @vitest-environment jsdom */
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BESIDE, modelOf, mountPlace, type Asked } from "./screener-world.js";

/**
 * Two stopped mailboxes under an empty Waiting queue: each address named on a row of its own, all the rows in one
 * single list, and the Mailboxes press outside that list and going to it.
 */

let asked: Asked;
beforeEach(() => {
  asked = { flushes: 0 };
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(() => {
  forgetQuick();
  cleanup();
});

const TWO_STOPPED = {
  every: false,
  mailboxes: [
    { id: "mb-one", address: "a@example.test", why: "stopped" },
    { id: "mb-two", address: "b@example.test", why: "stopped" },
  ],
};
const beside = { ...BESIDE, facts: { ...BESIDE.facts, notOrganizingYet: TWO_STOPPED as never } };
const named = () => screen.getAllByText(/Nothing organizes/);
/** The one list holding the named rows; with one list per address this fails before the fix. */
const theList = () => {
  const lists = new Set(named().map((line) => line.closest('[role="list"]')));
  expect(lists.size).toBe(1);
  return [...lists][0]!;
};

describe("stopped mailboxes under the empty queue", () => {
  it("names each address on a row of its own, one single list for all, in address order", () => {
    mountPlace(modelOf(asked), { beside });
    expect(named()).toHaveLength(2);
    const items = within(theList()).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toMatch(/a@example.test/);
    expect(items[1]!.textContent).toMatch(/b@example.test/);
  });

  it("one Mailboxes press outside that list, and a single click goes to the mailboxes", () => {
    const world = mountPlace(modelOf(asked), { beside });
    const list = theList();
    expect(screen.getAllByRole("button", { name: "Mailboxes" })).toHaveLength(1);
    const press = screen.getByRole("button", { name: "Mailboxes" });
    expect(list.contains(press)).toBe(false);
    fireEvent.click(press);
    expect(world.address.read()).toBe("#/settings/mailboxes");
  });
});
