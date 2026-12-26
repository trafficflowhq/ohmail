/** @vitest-environment jsdom */
/**
 * Saving an untouched name field must not revert a calendar renamed elsewhere: the field follows the newer record
 * while nobody typed, and keeps what was typed once somebody did.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CalendarRecord } from "@ohmail/app-logic/calendar";
import { CalendarMenu } from "../../src/calsettings/accounts/AccountLines.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };
import { calendarRecord } from "../calsetup/world.js";

afterEach(cleanup);

beforeAll(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});

type MenuProps = {
  calendar: CalendarRecord;
  renaming: boolean;
  close: () => void;
  setName: (name: string) => void;
};

function Harness({ calendar, renaming, close, setName }: MenuProps) {
  const anchor = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button ref={anchor}>open</button>
      <CalendarMenu
        calendar={calendar}
        anchor={anchor}
        renaming={renaming}
        close={close}
        setName={setName}
        newEventsHere={null}
      />
    </>
  );
}

const show = (props: MenuProps): ReactNode => (
  <TextProvider locale="en" messages={calsettingsEn as unknown as Messages} timeZone="UTC">
    <Harness {...props} />
  </TextProvider>
);
const mount = (props: MenuProps) => render(show(props));

const nameField = () => screen.getByLabelText("Name here") as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: "Save" });

describe("a calendar renamed elsewhere", () => {
  it("keeps the newer name when the rename card opens with an untouched field", () => {
    const close = vi.fn();
    const setName = vi.fn();
    const view = mount({ calendar: calendarRecord({ name: "Studio" }), renaming: false, close, setName });
    view.rerender(show({ calendar: calendarRecord({ name: "Workshop" }), renaming: false, close, setName }));
    view.rerender(show({ calendar: calendarRecord({ name: "Workshop" }), renaming: true, close, setName }));
    expect(nameField().value).toBe("Workshop");
    fireEvent.click(saveButton());
    expect(close).toHaveBeenCalledTimes(1);
    expect(setName).not.toHaveBeenCalled();
  });

  it("holds typed words across a newer remote name and saves the trimmed words", () => {
    const close = vi.fn();
    const setName = vi.fn();
    const view = mount({ calendar: calendarRecord({ name: "Studio" }), renaming: true, close, setName });
    fireEvent.change(nameField(), { target: { value: " Atelier " } });
    expect(nameField().value).toBe(" Atelier ");
    view.rerender(show({ calendar: calendarRecord({ name: "Workshop" }), renaming: true, close, setName }));
    expect(nameField().value).toBe(" Atelier ");
    fireEvent.click(saveButton());
    expect(setName).toHaveBeenCalledTimes(1);
    expect(setName).toHaveBeenCalledWith("Atelier");
    expect(close).toHaveBeenCalledTimes(1);
  });
});
