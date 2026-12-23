/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useFrame } from "../../src/frame/commands.js";
import { letter } from "../reader/support/mail.js";
import { listSeat } from "./list-seat.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

/** A place one comes back from, whose close names the list and nothing in it. */
function Passing() {
  const { commands } = useFrame();
  return (
    <button type="button" onClick={() => commands.go({ place: "history" })}>
      Close
    </button>
  );
}

const box = () => screen.getByRole("textbox", { name: "Search History" }) as HTMLInputElement;
const rows = () => document.querySelectorAll(".pl-scroll .oh-row[data-id]").length;
const seat = () => {
  const at = listSeat({
    letters: ["Kiln", "Clay"].map((subject) => letter(subject, { subject })),
    first: "#/history",
    // Search itself is not what is asked here, only that its way back finds the word.
    also: () => ({
      search: {
        id: "search",
        body: "search",
        rail: null,
        panes: { kind: "wide", Wide: Passing },
      },
    }),
  });
  fireEvent.change(box(), { target: { value: "clay" } });
  return at;
};

it("a word in a list's field goes when the person goes to another place, and stays over Search", async () => {
  const { address } = seat();
  await waitFor(() => expect(rows()).toBe(1));
  act(() => address.write("#/search", "push"));
  act(() => address.write("#/history", "push"));
  expect(box().value).toBe("clay");
  act(() => address.write("#/tags", "push"));
  act(() => address.write("#/history", "push"));
  expect(box().value).toBe("");
  expect(rows()).toBe(2);
});

it("a way back that names the list alone, as closing a letter one writes does, keeps its word", async () => {
  const { address } = seat();
  await waitFor(() => expect(rows()).toBe(1));
  act(() => address.write("#/search", "push"));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(box().value).toBe("clay");
  expect(rows()).toBe(1);
});

it("a press on the open place in the rail shows the whole place", async () => {
  seat();
  await waitFor(() => expect(rows()).toBe(1));
  fireEvent.click(document.querySelector('[data-rail-id="history"] button')!);
  expect(box().value).toBe("");
  await waitFor(() => expect(rows()).toBe(2));
});
