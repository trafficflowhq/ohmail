/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TickList, type TickPerson } from "@ohmail/ui/mail";

afterEach(cleanup);

/**
 * THE COUNT IN FIND: after a first-run search the heading says how many people match, so a screen reader must hear
 * the new number when the list changes.
 */
describe("TickList count in Find", () => {
  const PEOPLE: TickPerson[] = [
    { id: "one", name: "Row one", address: "one@example.test", on: false },
    { id: "two", name: "Row two", address: "two@example.test", on: false },
  ];
  const list = (more: Partial<Parameters<typeof TickList>[0]> = {}) => (
    <TickList figure="2" words="people" label="People" people={PEOPLE} {...more} />
  );
  const find = (value: string, onChange: (value: string) => void) => ({
    label: "Find",
    placeholder: "Find",
    value,
    onChange,
  });

  it("the heading keeps its place and says the new count when the field finds no one", () => {
    const onChange = vi.fn();
    const { rerender } = render(list({ find: find("", onChange) }));
    const field = screen.getByPlaceholderText("Find") as HTMLInputElement;
    field.focus();
    const head = screen.getByRole("heading", { level: 2 });
    rerender(list({ figure: "0", people: [], find: find("x", onChange) }));
    const after = screen.getByRole("heading", { level: 2 });
    expect(after).toBe(head);
    expect(after.textContent).toBe("0 people");
    expect(after.getAttribute("aria-live")).toBe("polite");
    expect(after.getAttribute("aria-atomic")).toBe("true");
    /* The field keeps what the person typed, and the focus stays in it. */
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("x");
  });

  it("once the ticks are taken the heading stands plain, with neither live attribute", () => {
    const onChange = vi.fn();
    const { rerender } = render(list({ find: find("", onChange) }));
    const head = screen.getByRole("heading", { level: 2 });
    expect(head.getAttribute("aria-live")).toBe("polite");
    rerender(list({ find: find("x", onChange), settled: true }));
    expect(screen.getByRole("heading", { level: 2 })).toBe(head);
    expect(head.hasAttribute("aria-live")).toBe(false);
    expect(head.hasAttribute("aria-atomic")).toBe(false);
  });
});
