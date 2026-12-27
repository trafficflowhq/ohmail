/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgendaRow } from "@ohmail/ui/calendar";
import { Row } from "../../src/mail/index.js";

afterEach(cleanup);

const findRow = (container: HTMLElement): HTMLElement =>
  container.querySelector<HTMLElement>(".oh-row-open") ?? container.querySelector<HTMLElement>(".oh-row")!;

const findAgenda = (): HTMLElement => screen.getByRole("button", { name: /Visit/ });

describe("one press opens a row", () => {
  it("leaves composing keys to the input method: no opening on either row", () => {
    const onOpen = vi.fn();
    const onPointerOpen = vi.fn();
    const onKeyboardOpen = vi.fn();
    const { container } = render(
      <>
        <AgendaRow mark={{ kind: "outlined" }} title="Visit" time="10:00" onOpen={onOpen} />
        <Row
          who="Plans desk"
          address="plans@desk.example"
          people={[{ name: "Plans desk", address: "plans@desk.example" }]}
          subject="Plans"
          when="08:12"
          onOpen={onPointerOpen}
          onKeyboardOpen={onKeyboardOpen}
        />
      </>,
    );
    const agenda = findAgenda();
    const mail = findRow(container);
    expect(fireEvent.keyDown(agenda, { key: "Enter", isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(agenda, { key: " ", keyCode: 229 })).toBe(true);
    expect(fireEvent.keyDown(mail, { key: "Enter", isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(mail, { key: " ", keyCode: 229 })).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
    expect(onPointerOpen).not.toHaveBeenCalled();
    expect(onKeyboardOpen).not.toHaveBeenCalled();
  });

  it("opens once on the first press and stays shut while the key is held", () => {
    const onOpen = vi.fn();
    const onPointerOpen = vi.fn();
    const onKeyboardOpen = vi.fn();
    const { container } = render(
      <>
        <AgendaRow mark={{ kind: "outlined" }} title="Visit" time="10:00" onOpen={onOpen} />
        <Row
          who="Plans desk"
          address="plans@desk.example"
          people={[{ name: "Plans desk", address: "plans@desk.example" }]}
          subject="Plans"
          when="08:12"
          onOpen={onPointerOpen}
          onKeyboardOpen={onKeyboardOpen}
        />
      </>,
    );
    const agenda = findAgenda();
    const mail = findRow(container);
    expect(fireEvent.keyDown(agenda, { key: "Enter" })).toBe(false);
    expect(fireEvent.keyDown(agenda, { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(agenda, { key: " ", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(mail, { key: "Enter" })).toBe(false);
    expect(fireEvent.keyDown(mail, { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(mail, { key: " ", repeat: true })).toBe(false);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onKeyboardOpen).toHaveBeenCalledTimes(1);
    expect(onPointerOpen).not.toHaveBeenCalled();
  });
});
