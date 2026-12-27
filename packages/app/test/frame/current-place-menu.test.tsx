/** @vitest-environment jsdom */
/*
 * The place menu is opened on one render and can stay open across others: while it stands, the place may change its
 * name, its language, or its press. The menu must say and run the current ones, read at the render the menu draws,
 * not the ones captured at the opening.
 */
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MailPlaceButton } from "../../src/frame/MailRailMenu.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import en from "../../messages/ohbox.en.json" with { type: "json" };
import de from "../../messages/ohbox.de.json" with { type: "json" };

afterEach(cleanup);

const WORDS = { en: en as Messages, de: de as Messages };

function shell(locale: "en" | "de", name: string, onPress: () => void): ReactNode {
  return (
    <TextProvider locale={locale} messages={WORDS[locale]} timeZone="UTC">
      <MailPlaceButton kind="place" icon="receipts" name={name} onPress={onPress}>
        R
      </MailPlaceButton>
    </TextProvider>
  );
}

it("the open place menu speaks the current name and runs the current press", () => {
  const first = vi.fn();
  const second = vi.fn();
  const { rerender } = render(shell("en", "Receipts", first));
  fireEvent.contextMenu(screen.getByRole("button", { name: "R" }));
  expect(screen.getByRole("menu", { name: "Receipts" })).toBeTruthy();
  rerender(shell("de", "Belege", second));
  expect(screen.getByRole("menu", { name: "Belege" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "Öffnen" }));
  expect(second, "the current press ran").toHaveBeenCalledTimes(1);
  expect(first, "the press from the opening ran").not.toHaveBeenCalled();
});

it("reopening the same place presses its current handler again", () => {
  const press = vi.fn();
  render(shell("de", "Belege", press));
  const button = screen.getByRole("button", { name: "R" });
  fireEvent.contextMenu(button);
  fireEvent.click(screen.getByRole("menuitem", { name: "Öffnen" }));
  fireEvent.contextMenu(button);
  fireEvent.click(screen.getByRole("menuitem", { name: "Öffnen" }));
  expect(press).toHaveBeenCalledTimes(2);
});
