/** @vitest-environment jsdom */
/**
 * The colour and rename commands open a further surface, so they must say so up front:
 * a screen reader hears aria-haspopup before pressing. The checked choice stays a plain radio.
 */
import { cleanup, render, screen } from "@testing-library/react";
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

function Harness({
  calendar,
  colour,
  rename,
  newEventsHere,
}: {
  calendar: CalendarRecord;
  colour: () => void;
  rename: () => void;
  newEventsHere: { on: boolean; set: () => void } | null;
}) {
  const anchor = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button ref={anchor}>open</button>
      <CalendarMenu
        calendar={calendar}
        anchor={anchor}
        renaming={false}
        close={() => {}}
        setName={() => {}}
        colour={colour}
        rename={rename}
        newEventsHere={newEventsHere}
      />
    </>
  );
}

function show(props: React.ComponentProps<typeof Harness>): ReactNode {
  return (
    <TextProvider locale="en" messages={calsettingsEn as unknown as Messages} timeZone="UTC">
      <Harness {...props} />
    </TextProvider>
  );
}

const mount = (props: React.ComponentProps<typeof Harness>) => render(show(props));

describe("a calendar's menu says what each command opens", () => {
  it("marks Colour and Rename here with aria-haspopup", () => {
    mount({
      calendar: calendarRecord({ name: "Studio" }),
      colour: vi.fn(),
      rename: vi.fn(),
      newEventsHere: { on: true, set: vi.fn() },
    });
    expect(screen.getByRole("menuitem", { name: "Colour" }).getAttribute("aria-haspopup")).toBe("menu");
    expect(screen.getByRole("menuitem", { name: "Rename here" }).getAttribute("aria-haspopup")).toBe(
      "dialog",
    );
  });

  it("leaves the checked new-events choice without aria-haspopup", () => {
    mount({
      calendar: calendarRecord({ name: "Studio" }),
      colour: vi.fn(),
      rename: vi.fn(),
      newEventsHere: { on: true, set: vi.fn() },
    });
    const choice = screen.getByRole("menuitemradio", { name: "New events go here" });
    expect(choice.getAttribute("aria-checked")).toBe("true");
    expect(choice.hasAttribute("aria-haspopup")).toBe(false);
  });
});
