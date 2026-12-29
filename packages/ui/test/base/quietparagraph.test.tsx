/** @vitest-environment jsdom */
/**
 * A field of several lines keeps typed words out of any polite live region: React mirrors the
 * value into the region's text node, so every key would be read back. The polite region rides on
 * the feedback paragraph alone, mounted (hidden, unnamed) even while empty so no grid gap opens.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Field } from "@ohmail/ui/base";

afterEach(cleanup);

function politeAncestor(el: Element | null): Element | null {
  while (el) {
    if (el.getAttribute("aria-live") === "polite") return el;
    el = el.parentElement;
  }
  return null;
}

describe("Field with several lines", () => {
  it("keeps typing out of the live region and lets the feedback paragraph speak the refusal", () => {
    const onChange = vi.fn();
    const { rerender, container } = render(
      <Field label="Ohbox" value="Client" lines={3} onChange={onChange} />,
    );
    const box = screen.getByLabelText("Ohbox");
    box.focus();
    fireEvent.change(box, { target: { value: "Clients" } });
    expect(onChange).toHaveBeenCalledWith("Clients");
    rerender(<Field label="Ohbox" value="Clients" lines={3} onChange={onChange} />);

    // The textbox has no polite ancestor holding what was typed, and the empty feedback
    // paragraph is the only polite node: mounted, hidden, with no id (so nothing describes it).
    expect(politeAncestor(box)).toBeNull();
    const said = container.querySelectorAll('[aria-live="polite"]');
    expect(said).toHaveLength(1);
    expect(said[0].textContent).toBe("");
    expect(said[0].id).toBe("");

    rerender(<Field label="Ohbox" value="Clients" lines={3} onChange={onChange} refusal="Try again" />);
    // The same paragraph now holds only the refusal, named by the field's description; the keys
    // never entered a region and focus never left the textbox.
    expect(politeAncestor(box)).toBeNull();
    const now = container.querySelectorAll('[aria-live="polite"]');
    expect(now).toHaveLength(1);
    expect(now[0]).toBe(said[0]);
    expect(now[0].textContent).toBe("Try again");
    expect(now[0].id).toBeTruthy();
    expect(document.getElementById(box.getAttribute("aria-describedby")!)).toBe(now[0]);
    expect(box).toBe(document.activeElement);
  });

  it("an urgent refusal on a field of several lines speaks once, as an alert with no polite region", () => {
    const { container, rerender } = render(
      <Field label="Ohbox" value="Client" lines={3} onChange={() => {}} refusal="Try again" />,
    );
    rerender(
      <Field label="Ohbox" value="Client" lines={3} onChange={() => {}} refusal="Try again" refusalAlert />,
    );
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(container.querySelectorAll('[aria-live="polite"]')).toHaveLength(0);
  });
});
