/** @vitest-environment jsdom */
/**
 * SEARCH TAKES THE KEYS EVERY TIME IT IS CHOSEN (finding two hundred sixteen): on a phone the dock's More drawer
 * holds the places the foot does not show, and Search can be chosen from it as often as one likes. The first choice
 * draws the field and puts the keys in it; a later one finds the field already standing, and its words stay. Those
 * words are the person's next question, so every choice asks for the keys again.
 */
import { act, fireEvent, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { message, mountMailFrame, unmountAll, waitFor } from "./_registered-mail-frame.js";

afterEach(unmountAll);

it("choosing Search again in the phone's More drawer puts the keys back in the field, with its words", async () => {
  const { el } = await mountMailFrame("#/ohbox", [message("one")], { phone: true });
  const dock = within(el.querySelector<HTMLElement>('[aria-label="Places"]')!);
  const more = dock.getByRole("button", { name: "More" });
  const field = () => el.querySelector<HTMLInputElement>('input[aria-label="Search"]');

  /* A browser puts the keys on a control the finger pressed: the drawer's return goes back to it. */
  const chooseSearch = async () => {
    more.focus();
    await act(async () => {
      fireEvent.click(more);
    });
    const sheet = within(el.querySelector<HTMLElement>('[role="dialog"]')!);
    const entry = sheet.getByRole("button", { name: "Search" });
    entry.focus();
    await act(async () => {
      fireEvent.click(entry);
    });
  };

  await chooseSearch();
  await waitFor(() => document.activeElement === field(), "Search's field takes the keys");
  await act(async () => {
    fireEvent.change(field()!, { target: { value: "Cypress" } });
  });
  await chooseSearch();
  expect(field()?.value, "the question stays while the drawer stands").toBe("Cypress");
  expect(document.activeElement, "the keys are in the field again").toBe(field());
});
