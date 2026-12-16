/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { listSeat } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";

afterEach(() => {
  cleanup();
  forgetQuick();
});

it("hides an unmatched Later letter and restores the reader and list position on clear", () => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
  const letters = ["Kiln", "Clay"].map((subject, index) => {
    const date = new Date(Date.UTC(2026, 10, 10 - index)).toISOString();
    return letter(subject, {
      subject,
      date,
      arrivedAt: date,
      unread: false,
      triage: { messageId: subject, state: "reply_later", setAt: date, updatedAt: date, bubbleUpAt: null },
    });
  });
  const { address } = listSeat({ letters, first: "#/triage/m/Kiln" });
  const filter = (value: string) =>
    fireEvent.change(screen.getByRole("textbox", { name: "Search Later" }), { target: { value } });
  const reader = () => screen.getByRole("region", { name: "Reading" }).textContent;
  const list = () => document.querySelector<HTMLElement>(".pl-scroll")!;
  const body = () => document.querySelector<HTMLElement>(".fr-reading .oh-sheet-scroll")!;
  expect(reader()).toContain("Kiln");
  list().scrollTop = 85;
  body().scrollTop = 140;
  filter("clay");
  expect(screen.queryAllByRole("button").filter((button) => button.matches(".oh-row-open"))).toHaveLength(1);
  expect(reader()).not.toContain("Kiln");
  expect(reader()).not.toContain("Clay");
  filter("quartz");
  expect(reader()).toContain("No message is open");
  expect(screen.queryAllByRole("button").filter((button) => button.matches(".oh-row-open"))).toHaveLength(0);
  expect(reader()).not.toContain("Kiln");
  expect(screen.getByText(/quartz/, { selector: ".oh-listline-words" })).toBeTruthy();
  list().scrollTop = 0;
  filter("");
  expect(reader()).toContain("Kiln");
  expect(address.read()).toBe("#/triage/m/Kiln");
  expect(list().scrollTop).toBe(85);
  expect(body().scrollTop).toBe(140);
});
