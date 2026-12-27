/** @vitest-environment jsdom */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { issue, mountStreamFrame } from "./registered-world.js";

afterEach(cleanup);

const person = (name: string) => ({ name, address: `${name.toLowerCase()}@example.test` });
const card = () => within(screen.getByRole("region", { name: "News stream" }));

it("opens the card when the To list is absent and the Cc carries two people", () => {
  mountStreamFrame({
    at: "#/reads",
    letters: [issue("first", 12, { to: undefined, cc: [person("Adele"), person("Bill")] })],
  });
  expect(card().getByRole("heading", { name: "Issue 12" })).toBeTruthy();
  expect(card().getByRole("button", { name: "Adele" })).toBeTruthy();
});

it("opens the card when the Cc list is absent and the To carries two people", () => {
  mountStreamFrame({
    at: "#/reads",
    letters: [issue("first", 12, { cc: undefined, to: [person("Adele"), person("Bill")] })],
  });
  expect(card().getByRole("heading", { name: "Issue 12" })).toBeTruthy();
  expect(card().getByRole("button", { name: "Adele" })).toBeTruthy();
});

it("keeps the head quiet when the letter names a single recipient", () => {
  mountStreamFrame({ at: "#/reads", letters: [issue("first", 12, { to: [person("Adele")], cc: [] })] });
  expect(card().getByRole("heading", { name: "Issue 12" })).toBeTruthy();
  expect(card().queryByRole("button", { name: "Adele" })).toBeNull();
});
