/** @vitest-environment jsdom */
/**
 * Field refusal announcement.
 *
 * A refusal with refusalAlert must be announced ONCE: the paragraph carries the alert role
 * and the enclosing wrapper stands its polite live region down while that urgent refusal
 * shows. Without refusalAlert the wrapper keeps being the polite live region: refusals
 * arriving and changing ride in it, with no alert role.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Field } from "../src/base/index.js";

afterEach(cleanup);

describe("Field refusal announcement", () => {
  it("an urgent refusal speaks once, as an alert with no polite ancestor, from the focused invalid field", () => {
    const { rerender, container } = render(
      <Field label="Limit" value="5" onChange={() => {}} hint="Up to 100" refusalAlert />,
    );
    const box = screen.getByLabelText("Limit");
    box.focus();
    rerender(
      <Field
        label="Limit"
        value="5"
        onChange={() => {}}
        hint="Up to 100"
        refusalAlert
        refusal="Too large."
      />,
    );

    const alerts = container.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    const alert = alerts[0];
    expect(alert.textContent).toContain("Too large.");
    // No polite live region above it: the words must not be announced a second time.
    let above: HTMLElement | null = alert.parentElement;
    while (above) {
      expect(above.getAttribute("aria-live")).not.toBe("polite");
      above = above.parentElement;
    }
    expect(box).toBe(document.activeElement);
    expect(box.getAttribute("aria-invalid")).toBe("true");
    // The same focused input is described by the alert it was just shown.
    const describing = document.getElementById(box.getAttribute("aria-describedby")!);
    expect(describing).toBe(alert);
  });

  it("stands the polite wrapper back up when the refusal clears, and an ordinary refusal rides in it without an alert", () => {
    const { container, rerender } = render(
      <Field
        label="Limit"
        value="5"
        onChange={() => {}}
        hint="Up to 100"
        refusalAlert
        refusal="Too large."
      />,
    );
    const wrapper = container.querySelector<HTMLElement>(".oh-field")!;
    expect(wrapper.getAttribute("aria-live")).toBeNull();

    rerender(<Field label="Limit" value="5" onChange={() => {}} hint="Up to 100" refusalAlert />);
    expect(wrapper.getAttribute("aria-live")).toBe("polite");
    const box = screen.getByLabelText("Limit");
    const saying = document.getElementById(box.getAttribute("aria-describedby")!);
    expect(saying?.textContent).toBe("Up to 100");

    // An ordinary refusal (no refusalAlert) changes inside the same polite node, never as an alert.
    rerender(<Field label="Limit" value="5" onChange={() => {}} refusal="Too large." />);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(wrapper.getAttribute("aria-live")).toBe("polite");
    rerender(<Field label="Limit" value="5" onChange={() => {}} refusal="Still too large." />);
    expect(wrapper.textContent).toContain("Still too large.");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(wrapper.getAttribute("aria-live")).toBe("polite");
  });
});
