/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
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

const goes = () => ({
  label: "Where",
  places: [{ value: "a", label: "A" }],
});

const card = (now: { line: string; place: string; description?: string }) => (
  <ContactCard {...base} goes={goes()} now={now} />
);

const nowParagraph = () => document.querySelector<HTMLElement>(".oh-contactcard-now")!;

it("mail split over places is heard with the count the short line leaves out", () => {
  render(card({ line: "Now in 2 places", place: "", description: "5 messages — News 3 · Ohbox 2" }));
  expect(heard(nowParagraph())).toBe("Now in 2 places 5 messages — News 3 · Ohbox 2");
});

it("one place with a full description hears only that sentence, from the same card", () => {
  const { rerender } = render(
    card({ line: "Now in 2 places", place: "", description: "5 messages — split" }),
  );
  rerender(card({ line: "Now in News", place: "News", description: "5 messages — now in News" }));
  expect(heard(nowParagraph())).toBe("5 messages — now in News");
});

it("one place without a description keeps its visible line readable", () => {
  render(card({ line: "Now in News", place: "News" }));
  expect(heard(nowParagraph())).toBe("Now in News");
  expect(nowParagraph().querySelector("b")?.textContent).toBe("News");
});
