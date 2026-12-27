/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ContactCard } from "../../src/mail/index.js";
import { heard } from "../heard.js";

afterEach(cleanup);

const base = {
  open: true,
  label: "Person",
  onClose: () => {},
  person: { name: "A", address: "" },
};

const goes = (note?: string) => ({
  label: "Where",
  note,
  places: [{ value: "a", label: "A" }],
});

it("a card whose count has not arrived shows no status", () => {
  render(<ContactCard {...base} goes={goes()} />);
  expect(screen.queryByRole("status")).toBeNull();
});

it("a count that arrives is held from a screen reader for a beat, then said; later counts are said at once", async () => {
  const { rerender } = render(<ContactCard {...base} goes={goes()} />);
  rerender(<ContactCard {...base} goes={goes("Moves 4")} />);
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("Moves 4");
  expect(heard(status)).toBe("");
  await waitFor(() => expect(heard(status)).toBe("Moves 4"));
  rerender(<ContactCard {...base} goes={goes("Moves 2")} />);
  expect(heard(status)).toBe("Moves 2");
});
