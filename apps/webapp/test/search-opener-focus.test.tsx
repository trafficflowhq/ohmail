/** @vitest-environment jsdom */
import { act, fireEvent, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { message, mountMailFrame, unmountAll, waitFor } from "./_registered-mail-frame.js";

afterEach(unmountAll);

it("Search, opened from the rail, returns to the rail's Search row", async () => {
  const { el } = await mountMailFrame("#/ohbox", [message("one")]);
  const view = within(el);
  const opener = view.getByRole("button", { name: "Search" });
  opener.focus();
  await act(async () => {
    fireEvent.keyDown(opener, { key: "Enter" });
    fireEvent.click(opener);
  });
  const searchField = () => view.queryByRole("textbox", { name: "Search" });
  await waitFor(() => document.activeElement === searchField(), "Search field takes focus");
  await act(async () => {
    fireEvent.keyDown(searchField()!, { key: "Escape" });
  });
  await waitFor(() => searchField() === null, "Escape leaves Search");
  expect(document.activeElement).toBe(opener);
});

it("selecting Search again in the phone More drawer focuses the existing query", async () => {
  const { el } = await mountMailFrame("#/ohbox", [message("one")], { phone: true });
  const view = within(el);
  const search = () => view.getByRole<HTMLInputElement>("textbox", { name: "Search" });
  const openMore = async () => {
    const more = view.getByRole("button", { name: "More" });
    more.focus();
    await act(async () => { fireEvent.click(more); });
    return within(view.getByRole("dialog", { name: "More" })).getByRole("button", { name: "Search" });
  };
  const opener = await openMore();
  await act(async () => { fireEvent.click(opener); });
  await waitFor(() => view.queryByRole("textbox", { name: "Search" }) !== null, "Search opens");
  // The first press on Search takes the keyboard to the field too.
  expect(document.activeElement).toBe(search());
  fireEvent.change(search(), { target: { value: "Cypress" } });
  const again = await openMore();
  again.focus();
  await act(async () => { fireEvent.click(again); });
  expect(search().value).toBe("Cypress");
  expect(document.activeElement).toBe(search());
});

it("returning from Screener restores the Ohbox scroll position", async () => {
  const { el, address } = await mountMailFrame("#/ohbox", [message("one")]);
  const scroller = () => el.querySelector<HTMLElement>(".fr-list .ob-scroll")!;
  scroller().scrollTop = 220;
  await act(async () => { address.visit("#/screener"); });
  expect(scroller()).toBeNull();
  await act(async () => { address.visit("#/ohbox"); });
  expect(scroller().scrollTop).toBe(220);
});
