/** @vitest-environment jsdom */
/**
 * On a phone the first choice from More draws Search with the keys in its field, ready to type.
 * Choosing Search again while it is already open returns focus to the existing query.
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
  await waitFor(() => field() !== null, "Search opens");
  expect(document.activeElement, "Search opens ready to type").toBe(field());
  await act(async () => {
    fireEvent.change(field()!, { target: { value: "Cypress" } });
  });
  await chooseSearch();
  expect(field()?.value, "the question stays while the drawer stands").toBe("Cypress");
  expect(document.activeElement, "the keys are in the field again").toBe(field());
});
