/** @vitest-environment jsdom */
import { cleanup, createEvent, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CalendarAccess } from "../../src/calendar/CalendarAccess.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };

const words = calendarEn as Messages;

function mount() {
  const go = vi.fn();
  const view = render(
    <FrameContext.Provider value={{ api: { commands: { go } } } as unknown as FrameInner}>
      <TextProvider locale="en" messages={words} timeZone="UTC">
        <CalendarAccess calendars={[]} connections={new Map()} />
      </TextProvider>
    </FrameContext.Provider>,
  );
  return { go, link: view.getByRole("link") };
}

afterEach(cleanup);

describe("the accounts link in the no-access line", () => {
  it("points at the accounts fragment already", () => {
    const { link } = mount();
    expect(link.getAttribute("href")).toBe("#/cal/calendars/calaccounts");
  });

  it.each([
    ["ctrl", { ctrlKey: true }],
    ["meta", { metaKey: true }],
    ["shift", { shiftKey: true }],
    ["alt", { altKey: true }],
    ["a middle button", { button: 1 }],
  ])("leaves a %s click to the browser and does not call go", (_name, options) => {
    const { go, link } = mount();
    const event = createEvent.click(link, options);
    fireEvent(link, event);
    expect(event.defaultPrevented).toBe(false);
    expect(go).not.toHaveBeenCalled();
  });

  it("leaves an already prevented event alone", () => {
    const { go, link } = mount();
    const event = createEvent.click(link);
    event.preventDefault();
    fireEvent(link, event);
    expect(go).not.toHaveBeenCalled();
  });

  it("still routes an ordinary click in this window", () => {
    const { go, link } = mount();
    const event = createEvent.click(link);
    fireEvent(link, event);
    expect(event.defaultPrevented).toBe(true);
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith({
      place: "calsettings",
      sub: "calaccounts",
      open: null,
      stage: null,
      words: {},
    });
  });
});
