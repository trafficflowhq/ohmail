/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RadioLines } from "../../src/base/index.js";

afterEach(cleanup);

const options = [
  { value: "sender", label: "This address" },
  { value: "domain", label: "Everyone at erdton.example" },
] as const;

describe("RadioLines Enter in a form", () => {
  it("a repeat Enter alone does not submit", () => {
    const onSubmit = vi.fn((event: SubmitEvent) => event.preventDefault());
    render(
      <form onSubmit={(event) => onSubmit(event.nativeEvent as SubmitEvent)}>
        <RadioLines label="Whose mail" options={options} value="sender" />
        <button>Continue</button>
      </form>,
    );
    const chosen = screen.getByRole("radio", { checked: true });
    expect(fireEvent.keyDown(chosen, { key: "Enter", repeat: true })).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("Ctrl with Enter belongs to the page and does not submit", () => {
    const onSubmit = vi.fn((event: SubmitEvent) => event.preventDefault());
    render(
      <form onSubmit={(event) => onSubmit(event.nativeEvent as SubmitEvent)}>
        <RadioLines label="Whose mail" options={options} value="sender" />
        <button>Continue</button>
      </form>,
    );
    const chosen = screen.getByRole("radio", { checked: true });
    expect(fireEvent.keyDown(chosen, { key: "Enter", ctrlKey: true })).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("plain Enter submits once through Continue without selecting the radio again", () => {
    const onChange = vi.fn();
    const onSubmit = vi.fn((event: SubmitEvent) => event.preventDefault());
    render(
      <form onSubmit={(event) => onSubmit(event.nativeEvent as SubmitEvent)}>
        <RadioLines label="Whose mail" options={options} value="sender" onChange={onChange} />
        <button>Continue</button>
      </form>,
    );
    const chosen = screen.getByRole("radio", { checked: true });
    expect(fireEvent.keyDown(chosen, { key: "Enter" })).toBe(false);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0].submitter).toBe(screen.getByRole("button", { name: "Continue" }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
