/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Row } from "../../src/mail/index.js";

afterEach(cleanup);

const findRow = (container: HTMLElement): HTMLElement =>
  container.querySelector<HTMLElement>(".oh-row-open") ?? container.querySelector<HTMLElement>(".oh-row")!;

const renderMail = () => {
  const onOpen = vi.fn();
  const onKeyboardOpen = vi.fn();
  const { container } = render(
    <Row
      who="Plans desk"
      address="plans@desk.example"
      people={[{ name: "Plans desk", address: "plans@desk.example" }]}
      subject="Plans"
      when="08:12"
      onOpen={onOpen}
      onKeyboardOpen={onKeyboardOpen}
    />,
  );
  return { row: findRow(container), onOpen, onKeyboardOpen };
};

describe("modified presses leave a mail row alone", () => {
  it("opens nothing on Alt+Enter, Meta+Enter or Ctrl+Space", () => {
    const { row, onOpen, onKeyboardOpen } = renderMail();
    row.focus();
    expect(fireEvent.keyDown(row, { key: "Enter", altKey: true })).toBe(true);
    expect(fireEvent.keyDown(row, { key: "Enter", metaKey: true })).toBe(true);
    expect(fireEvent.keyDown(row, { key: " ", ctrlKey: true })).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
    expect(onKeyboardOpen).not.toHaveBeenCalled();
  });

  it("still opens on plain Enter", () => {
    const { row, onOpen, onKeyboardOpen } = renderMail();
    row.focus();
    expect(fireEvent.keyDown(row, { key: "Enter" })).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();
    expect(onKeyboardOpen).toHaveBeenCalledTimes(1);
  });
});
