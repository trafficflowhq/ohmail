/** @vitest-environment jsdom */
/**
 * After an offline refusal the pane asks again once the network returns, without a remount; a trip through
 * offline and back after a success reads nothing more and keeps the rows.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };
import { NetworkContext } from "@ohmail/app-logic/session/browser-online";
import { CalendarDeviceContext, CALENDAR_DEVICE_START } from "../../src/calsettings/device.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { MailCalendarPane } from "../../src/calsettings/view/MailCalendarPane.js";

afterEach(cleanup);

const WORDS = { ...calsettingsEn } as unknown as Messages;
const WORK = [{ id: "a", address: "Work", status: "connected" }];

/** A stable online store: a mutable boolean, a subscribe that captures the change callback. */
function onlineStore(start: boolean) {
  let online = start;
  let changed: (() => void) | undefined;
  return {
    store: {
      read: () => online,
      subscribe(callback: () => void) {
        changed = callback;
        return () => {
          changed = undefined;
        };
      },
    },
    set(next: boolean) {
      online = next;
      changed?.();
    },
  };
}

function tree(read: unknown, net: { read(): boolean; subscribe(changed: () => void): () => void }) {
  return (
    <NetworkContext.Provider value={net}>
      <FrameContext.Provider
        value={
          {
            api: { host: { reads: { mailboxes: read } }, commands: { go: vi.fn() } },
          } as unknown as FrameInner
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
    </NetworkContext.Provider>
  );
}

describe("the mailbox list when the network returns", () => {
  it("reads again on reconnect and shows the rows without a remount", async () => {
    const net = onlineStore(false);
    const read = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue(WORK);
    render(tree(read, net.store));
    await act(async () => undefined);
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Work")).toBeNull();
    expect(screen.queryByText("No mailbox")).toBeNull();
    await act(async () => net.set(true));
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Work")).toBeTruthy();
  });

  it("stays quiet through an offline trip after a success", async () => {
    const net = onlineStore(false);
    const read = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue(WORK);
    render(tree(read, net.store));
    await act(async () => undefined);
    await act(async () => net.set(true));
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => net.set(false));
    await act(async () => net.set(true));
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Work")).toBeTruthy();
  });
});
