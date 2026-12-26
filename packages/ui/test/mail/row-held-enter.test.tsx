/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Row } from "../../src/mail/index.js";

afterEach(cleanup);

it("opens a letter once while Enter is held", () => {
  const onOpen = vi.fn();
  const { container } = render(
    <Row
      who="Nora Weiss"
      address="nora@weiss.example"
      people={[{ name: "Nora Weiss", address: "nora@weiss.example" }]}
      subject="Plans"
      when="08:12"
      onOpen={onOpen}
    />,
  );
  const row =
    container.querySelector<HTMLElement>(".oh-row-open") ?? container.querySelector<HTMLElement>(".oh-row")!;
  fireEvent.keyDown(row, { key: "Enter" });
  fireEvent.keyDown(row, { key: "Enter", repeat: true });
  fireEvent.keyDown(row, { key: "Enter", repeat: true });
  expect(onOpen).toHaveBeenCalledTimes(1);
});
