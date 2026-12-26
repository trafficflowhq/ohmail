/** @vitest-environment jsdom */
/**
 * A replacement mailbox reader that refuses leaves no stale rows: the change of reader clears the previous answer,
 * and a refusing or none reader leaves neither the old address nor the no-mailbox sentence on screen.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };
import { CalendarDeviceContext, CALENDAR_DEVICE_START } from "../../src/calsettings/device.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { NONE } from "../../src/host/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { MailCalendarPane } from "../../src/calsettings/view/MailCalendarPane.js";

afterEach(cleanup);

const WORDS = { ...calsettingsEn } as unknown as Messages;
const OLD_BOX = [{ id: "a", address: "Old Box", status: "connected" }];

/** The pane in the frame's seat and the calendar's own seat, with the given mailbox reader. */
function tree(read: unknown) {
  return (
    <FrameContext.Provider
      value={
        { api: { host: { reads: { mailboxes: read } }, commands: { go: vi.fn() } } } as unknown as FrameInner
      }
    >
      <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
        <CalendarDeviceContext.Provider
          value={{ settings: CALENDAR_DEVICE_START, change: vi.fn(() => true) }}
        >
          <MailCalendarPane />
        </CalendarDeviceContext.Provider>
      </TextProvider>
    </FrameContext.Provider>
  );
}

describe("the mailbox list changing", () => {
  it("clears the rows when a replacement reader refuses and keeps them clear on none", async () => {
    const answering = vi.fn().mockResolvedValue(OLD_BOX);
    const refusing = vi.fn().mockRejectedValue(new TypeError("no network"));
    const view = render(tree(answering));
    await act(async () => undefined);
    expect(screen.getByText("Old Box")).toBeTruthy();
    view.rerender(tree(refusing));
    await act(async () => undefined);
    expect(refusing).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Old Box")).toBeNull();
    expect(screen.queryByText("No mailbox")).toBeNull();
    view.rerender(tree(answering));
    await act(async () => undefined);
    expect(screen.getByText("Old Box")).toBeTruthy();
    view.rerender(tree(NONE));
    await act(async () => undefined);
    expect(screen.queryByText("Old Box")).toBeNull();
    expect(screen.queryByText("No mailbox")).toBeNull();
  });

  it("still says no mailbox when the reader answers with no row", async () => {
    render(tree(vi.fn().mockResolvedValue([])));
    await act(async () => undefined);
    expect(screen.getByText("No mailbox")).toBeTruthy();
  });
});
