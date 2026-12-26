/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RadioLines } from "@ohmail/ui/base";

afterEach(cleanup);

const pair = [
  { value: "a", label: "a" },
  { value: "b", label: "b" },
];

describe("RadioLines keeps document navigation keys for the page", () => {
  it("Ctrl and Meta with an arrow or the end leave the choice alone and keep the key", () => {
    const onChange = vi.fn();
    render(<RadioLines label="Choice" options={pair} value="a" onChange={onChange} />);
    for (const init of [
      { key: "End", ctrlKey: true },
      { key: "ArrowDown", metaKey: true },
    ]) {
      const radio = screen.getByRole("radio", { name: "a" });
      radio.focus();
      expect(fireEvent.keyDown(radio, init), JSON.stringify(init)).toBe(true);
      expect(onChange).not.toHaveBeenCalled();
      expect(radio).toBe(document.activeElement);
    }
  });

  it("plain End still cancels, chooses the last choice and focuses it", () => {
    const onChange = vi.fn();
    render(<RadioLines label="Choice" options={pair} value="a" onChange={onChange} />);
    const radio = screen.getByRole("radio", { name: "a" });
    radio.focus();
    expect(fireEvent.keyDown(radio, { key: "End" })).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("b");
    expect(screen.getByRole("radio", { name: "b" })).toBe(document.activeElement);
  });
});
