/** @vitest-environment jsdom */
/**
 * When the phone refuses a write (storage lost), a switch on the mail-and-calendar pane says "Not saved." and the
 * switch stays as it was: every refused change is reported once, a change that lands is silent.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };
import { CALENDAR_DEVICE_START, CalendarDeviceContext } from "../../src/calsettings/device.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { MailCalendarPane } from "../../src/calsettings/view/MailCalendarPane.js";

afterEach(cleanup);

const WORDS = { ...calsettingsEn } as unknown as Messages;

describe("the phone refusing a switch write", () => {
  it("reports each refusal once and leaves every switch as it was", async () => {
    const report = vi.fn();
    let tries = 0;
    const change = vi.fn(() => (tries += 1) > 2);
    render(
      <FrameContext.Provider
        value={
          {
            api: {
              host: { reads: { mailboxes: vi.fn().mockResolvedValue([]) } },
              commands: { go: vi.fn() },
              report,
            },
          } as unknown as FrameInner
        }
      >
        <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
          <CalendarDeviceContext.Provider
            value={{
              settings: { ...CALENDAR_DEVICE_START, mailOffers: false, mailEvidenceOff: ["calendar"] },
              change,
            }}
          >
            <MailCalendarPane />
          </CalendarDeviceContext.Provider>
        </TextProvider>
      </FrameContext.Provider>,
    );
    await act(async () => undefined);
    const offer = screen.getByRole("switch", { name: "From mail" });
    const invitations = screen.getByRole("switch", { name: "Calendar invitations" });
    fireEvent.click(offer);
    fireEvent.click(invitations);
    expect(change).toHaveBeenNthCalledWith(1, { mailOffers: true });
    expect(change).toHaveBeenNthCalledWith(2, { mailEvidenceOff: [] });
    expect(report).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenLastCalledWith("Not saved.");
    expect(offer.getAttribute("aria-checked")).toBe("false");
    expect(invitations.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("switch", { name: "Dates the sender marked in the mail" }));
    expect(change).toHaveBeenNthCalledWith(3, { mailEvidenceOff: ["calendar", "data"] });
    expect(report).toHaveBeenCalledTimes(2);
  });
});
