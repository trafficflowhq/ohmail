/** @vitest-environment jsdom */
/**
 * THE CALENDAR'S TWO SETTINGS PANES: every control stands only where the setup's port has its door; where a member is
 * `none` the page holds no control for it at all. Where it has one, one press is one call, and what is shown follows
 * the mirror with no press.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calendarPortOf, type CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import type { CalendarSetupPort } from "@ohmail/app-logic/calendar/setup";
import { calendarAccountsPane, calendarViewPane } from "../../src/calsettings/index.js";
import { useCalendarPanes } from "../../src/calsettings/panes.js";
import { CalendarSettingsScope, useSharedCalendarSettings } from "../../src/calsettings/settings-read.js";
import { SettingsMenu } from "../../src/settings/SettingsMenu.js";
import { settingsPlace } from "../../src/settings/place.js";
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import type { ComponentType } from "react";
import type { CalendarPlaceId, PaneProps, PlaceEntry } from "../../src/frame/contract.js";
import type { None } from "../../src/host/index.js";
import type { PaneBodyProps } from "../../src/settings/contract.js";
import {
  calendarRecord,
  connectionRecord,
  mirror,
  mountFrame,
  NONE,
  setupPort,
  UPDATED,
} from "../calsetup/world.js";

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const SAID: CalendarSettingsWire = {
  enabledAt: UPDATED,
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: null,
  dayToMinute: null,
  newEventsCalendarId: "cal-1",
};
const SHUT: CalendarSetupPort = {
  ways: async () => [],
  connect: "none",
  signInAgain: "none",
  remove: "none",
  check: "none",
  setCalendar: "none",
  saveSettings: "none",
};

/** A pane's body standing as the calendar's settings place, in the frame. */
function paneAt(Body: ComponentType<PaneBodyProps>): PlaceEntry {
  return {
    id: "calsettings",
    body: "calsettings",
    rail: null,
    panes: { kind: "wide", Wide: ({ plan }: PaneProps) => <Body plan={plan} keysHere /> },
  };
}

function world() {
  const w = mirror(SAID);
  w.put("calendar_connection", "conn-1", connectionRecord());
  w.put(
    "calendar_connection",
    "conn-2",
    connectionRecord({
      id: "conn-2",
      label: "Home",
      status: "reconnect",
      serverHost: "caldav.icloud.com",
      createdAt: "2026-11-02T08:00:00.000Z",
    }),
  );
  w.put("calendar", "cal-1", calendarRecord());
  w.put("calendar", "cal-2", calendarRecord({ id: "cal-2", connectionId: "conn-2", name: "Family" }));
  return w;
}

function mountPane(which: "accounts" | "view", port: CalendarSetupPort | typeof NONE, w = world()) {
  const Body = which === "accounts" ? calendarAccountsPane.Body : calendarViewPane.Body;
  const made = mountFrame("#/cal/calendars", w, port, {
    entry: { places: { ...emptyPlaces(), calsettings: paneAt(Body) } },
  });
  return { ...made, w };
}
function emptyPlaces(): Record<CalendarPlaceId, PlaceEntry | None> {
  return {
    week: NONE,
    day: NONE,
    month: NONE,
    year: NONE,
    agenda: NONE,
    calsearch: NONE,
    frommail: NONE,
    calsettings: NONE,
  };
}
const openAll = () => {
  for (const row of screen
    .getAllByRole("button", { expanded: false })
    .filter((b) => b.closest(".oh-accountrow-head")))
    fireEvent.click(row);
};

describe("Calendar accounts", () => {
  it("scrolls the account named by a sign-in notice into view", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const w = mirror(SAID);
    for (const [id, label] of [
      ["conn-1", "Studio account"],
      ["conn-2", "Home"],
      ["conn-3", "Away"],
    ] as const)
      w.put(
        "calendar_connection",
        id,
        connectionRecord({
          id,
          label,
          createdAt:
            id === "conn-1" ? UPDATED : new Date(Date.UTC(2026, 10, Number(id.slice(-1)), 8)).toISOString(),
        }),
      );
    w.put("calendar", "cal-1", calendarRecord());
    mountFrame(
      "#/cal/calendars/calaccounts?account=conn-3",
      w,
      setupPort(async () => []),
    );
    await act(async () => undefined);
    await act(async () => undefined);
    expect(scroll).toHaveBeenCalled();
  });

  for (const port of [NONE, SHUT] as const) {
    it(`draws no control where ${port === NONE ? "the host hands in no port" : "every door is none"}`, async () => {
      mountPane("accounts", port);
      await act(async () => undefined);
      openAll();
      expect(screen.getByText("Studio")).toBeTruthy();
      expect(screen.getByText("Family")).toBeTruthy();
      expect(screen.queryByRole("switch")).toBeNull();
      for (const name of [/Add a calendar account/, /Sign in again/, /Check now/, /Remove/, /Rename/])
        expect(screen.queryByRole("button", { name })).toBeNull();
      expect(document.querySelector('[aria-haspopup="menu"]')).toBeNull();
    });
  }

  it("offers a new sign-in to a signed-out iCloud account and opens the setup at its sign-in", async () => {
    const port = setupPort(async () => ["icloud"]);
    const { address } = mountPane("accounts", port);
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(address.writes.at(-1)?.next).toMatch(
      /cal-setup\?step=signin&way=icloud&again=conn-2&from=settings/,
    );
    expect(port.signInAgain).not.toHaveBeenCalled();
  });

  it("offers no new sign-in where connecting has no door, for the sign-in is a step of the setup", async () => {
    mountPane(
      "accounts",
      setupPort(async () => ["icloud"], { connect: "none" }),
    );
    await act(async () => undefined);
    expect(screen.getByText("Home")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
  });

  it("offers no new sign-in for a way whose sign-in has no step here", async () => {
    const w = mirror(SAID);
    w.put(
      "calendar_connection",
      "conn-g",
      connectionRecord({ id: "conn-g", provider: "google", serverHost: null, status: "reconnect" }),
    );
    mountPane(
      "accounts",
      setupPort(async () => ["icloud"]),
      w,
    );
    await act(async () => undefined);
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
  });

  it("makes one call a press for Check now, Remove, a calendar's switch and its new name", async () => {
    const port = setupPort(async () => ["caldav"]);
    mountPane("accounts", port);
    await act(async () => undefined);
    openAll();
    const studio = screen.getAllByRole("group", { name: "Calendars" })[0]!;
    fireEvent.click(within(studio).getByRole("switch", { name: "Show Studio" }));
    expect(port.setCalendar).toHaveBeenCalledTimes(1);
    expect(port.setCalendar).toHaveBeenCalledWith("cal-1", { shown: false });

    fireEvent.click(screen.getAllByRole("button", { name: "Check now" })[0]!);
    expect(port.check).toHaveBeenCalledWith("conn-1");

    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]!);
    expect(port.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(port.remove).toHaveBeenCalledTimes(1);
    expect(port.remove).toHaveBeenCalledWith("conn-1");

    fireEvent.click(within(studio).getByRole("button", { name: /Studio/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename here" }));
    fireEvent.change(screen.getByLabelText("Name here"), { target: { value: "Atelier" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(port.setCalendar).toHaveBeenLastCalledWith("cal-1", { name: "Atelier" });
    expect(port.setCalendar).toHaveBeenCalledTimes(2);
  });

  it("uses ohcal's calendar colour picker from an opened account", async () => {
    const port = setupPort(async () => ["caldav"]);
    mountPane("accounts", port);
    await act(async () => undefined);
    openAll();
    const studio = screen.getAllByRole("group", { name: "Calendars" })[0]!;
    fireEvent.click(within(studio).getByRole("button", { name: "Studio" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Colour" }));
    const palette = screen.getByRole("menu", { name: "Colour" });
    expect(within(palette).getByRole("menuitemradio", { name: "Violet" })).toBeTruthy();
    fireEvent.click(within(palette).getByRole("menuitemradio", { name: "Violet" }));
    expect(port.setCalendar).toHaveBeenCalledWith("cal-1", { color: "#952eb8" });
  });

  it("keeps account-row calendar dots in a separated swatch cluster", async () => {
    const port = setupPort(async () => ["caldav"]);
    mountPane("accounts", port);
    await act(async () => undefined);
    const marks = document.querySelector(".oh-accountrow-marks");
    expect(marks).toBeTruthy();
    expect(marks?.children).toHaveLength(1);
    expect(marks?.classList.contains("oh-accountrow-marks")).toBe(true);
  });

  it.each(["caldav", "ics"] as const)(
    "keeps Check now available after requesting a %s check whose provider did not answer",
    async (provider) => {
      const w = world();
      w.put("calendar_connection", "conn-1", connectionRecord({ provider }));
      const port = setupPort(async () => [provider]);
      mountPane("accounts", port, w);
      await act(async () => undefined);
      const row = screen.getByRole("button", { name: /Studio account/ });
      fireEvent.click(row);
      const account = within(row.closest(".oh-accountrow")!);
      const checkedLine = account.getByRole("group", { name: "Checked" });
      const checked = within(checkedLine);
      const timestamp = checkedLine.querySelector(".oh-settingline-text")!;
      const lastChecked = timestamp.textContent;
      await act(async () => fireEvent.click(checked.getByRole("button", { name: "Check now" })));
      expect(port.check).toHaveBeenCalledWith("conn-1");
      expect(checked.queryByRole("button", { name: "Checked" })).toBeNull();

      act(() =>
        w.put(
          "calendar_connection",
          "conn-1",
          connectionRecord({ provider, status: "failing", errorCode: "host_unresolved" }),
        ),
      );
      expect(account.getByText("That server could not be found.")).toBeTruthy();
      expect(timestamp.textContent).toBe(lastChecked);
      fireEvent.click(checked.getByRole("button", { name: "Check now" }));
      expect(port.check).toHaveBeenCalledTimes(2);
      await act(async () => undefined);
    },
  );

  it("stays quiet when Check now meets a temporary refusal, and speaks only for one a person must act on", async () => {
    const temporary = Object.assign(new Error("asked a moment ago"), {
      status: 429,
      code: "rate_limited",
      retryable: true,
    });
    const lasting = Object.assign(new Error("stopped"), { status: 409, code: "stopped", retryable: false });
    const check = vi
      .fn()
      .mockRejectedValueOnce(temporary)
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockRejectedValueOnce(lasting);
    const port = setupPort(async () => ["caldav"], { check });
    mountPane("accounts", port);
    await act(async () => undefined);
    const row = screen.getByRole("button", { name: /Studio account/ });
    fireEvent.click(row);
    const checked = within(within(row.closest(".oh-accountrow")!).getByRole("group", { name: "Checked" }));
    for (const _quiet of [temporary, "offline"]) {
      await act(async () => fireEvent.click(checked.getByRole("button", { name: "Check now" })));
      expect(checked.queryByText("Couldn’t check")).toBeNull();
    }
    await act(async () => fireEvent.click(checked.getByRole("button", { name: "Check now" })));
    expect(checked.getByText("Couldn’t check")).toBeTruthy();
    expect(check).toHaveBeenCalledTimes(3);
  });

  it("keeps a connection in step through a temporary failure, and says only that it is behind when it lasts", async () => {
    const w = world();
    mountPane("accounts", NONE, w);
    await act(async () => undefined);
    for (const errorCode of [
      "timeout",
      "unavailable",
      "throttled",
      "connection_failed",
      "no_service",
      "unknown",
    ] as const) {
      act(() => w.put("calendar_connection", "conn-1", connectionRecord({ status: "active", errorCode })));
      expect(screen.queryByText("Not checked")).toBeNull();
    }
    act(() =>
      w.put(
        "calendar_connection",
        "conn-1",
        connectionRecord({ status: "failing", errorCode: "no_service" }),
      ),
    );
    openAll();
    expect(screen.getByText(/Calendars are behind since .+\. ohmail will try again\./)).toBeTruthy();
    expect(screen.queryByText("That server offers no calendars.")).toBeNull();
    expect(screen.queryByText("The server did not answer. It is tried again by itself.")).toBeNull();
  });

  it("shows Outlook in step during a short outage, behind after repeated failures, and in step after retry", async () => {
    const w = world();
    mountPane("accounts", NONE, w);
    await act(async () => undefined);
    openAll();
    const now = Date.now();
    const outlook = connectionRecord({
      provider: "microsoft",
      label: "Outlook",
      serverHost: null,
      lastSyncedAt: new Date(now - 60_000).toISOString(),
    });
    const publish = (fields: Partial<typeof outlook>) =>
      act(() => w.put("calendar_connection", outlook.id, { ...outlook, ...fields }));
    publish({ errorCode: "throttled", nextPollAt: new Date(now + 600_000).toISOString() });
    expect(screen.getByText("In step", { selector: ".oh-tag" })).toBeTruthy();
    expect(screen.queryByText(/Calendars are behind/)).toBeNull();

    publish({ status: "failing", errorCode: "throttled" });
    expect(screen.getByText(/Calendars are behind since .+\. ohmail will try again\./)).toBeTruthy();
    expect(screen.queryByText("In step")).toBeNull();

    publish({ lastSyncedAt: new Date(now).toISOString() });
    expect(screen.getByText("In step", { selector: ".oh-tag" })).toBeTruthy();
    expect(screen.queryByText(/Calendars are behind/)).toBeNull();
  });

  it("says a failing account's fault, and follows the mirror with no press", async () => {
    const w = world();
    mountPane("accounts", NONE, w);
    await act(async () => undefined);
    act(() =>
      w.put(
        "calendar_connection",
        "conn-1",
        connectionRecord({ status: "failing", errorCode: "host_unresolved" }),
      ),
    );
    expect(screen.getByText("Not checked", { selector: ".oh-tag" })).toBeTruthy();
    openAll();
    expect(screen.getByText("That server could not be found.")).toBeTruthy();
    act(() =>
      w.put(
        "calendar_connection",
        "conn-3",
        connectionRecord({ id: "conn-3", label: "Club", provider: "ics" }),
      ),
    );
    expect(screen.getByText("Club")).toBeTruthy();
  });

  it("shows that saved connections are kept when ohcal is off and can be resumed", async () => {
    const w = mirror({ ...SAID, enabledAt: null });
    const saveSettings = vi.fn(async () => SAID);
    const port = setupPort(async () => ["ics"], { saveSettings });
    mountFrame("#/cal/calendars", w, port, {
      entry: { places: { ...emptyPlaces(), calsettings: paneAt(calendarAccountsPane.Body) } },
      places: { settings: settingsPlace(null, () => ({ go: () => {}, startAt: null })) },
    });
    await act(async () => undefined);
    const toggle = screen.getByRole("switch", { name: "Use ohcal" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("ohcal is off. Any existing calendar connections are kept.")).toBeTruthy();
    expect(screen.queryByText("No calendar account")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a calendar account" })).toBeNull();

    await act(async () => fireEvent.click(toggle));
    expect(saveSettings).toHaveBeenCalledWith({ enabled: true });
    act(() => w.put("calendar_connection", "conn-1", connectionRecord()));
    expect(screen.getByText("Studio account")).toBeTruthy();
  });

  it("lets a person who never set up ohcal hide the switch to it, by saying ohcal is off; once off, no such line stands", async () => {
    const w = mirror({ ...SAID, enabledAt: null, unconfigured: true });
    const saveSettings = vi.fn(async () => ({ ...SAID, enabledAt: null }));
    const port = setupPort(async () => ["ics"], { saveSettings });
    mountFrame("#/cal/calendars", w, port, {
      entry: { places: { ...emptyPlaces(), calsettings: paneAt(calendarAccountsPane.Body) } },
      places: { settings: settingsPlace(null, () => ({ go: () => {}, startAt: null })) },
    });
    await act(async () => undefined);
    expect(screen.getByText("The switch to ohcal")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Hide" })));
    expect(saveSettings).toHaveBeenCalledWith({ enabled: false });
    expect(screen.queryByText("The switch to ohcal")).toBeNull();
  });

  it("explains the saved off setting before any calendar account has been added", async () => {
    const w = mirror({ ...SAID, enabledAt: null, newEventsCalendarId: null });
    mountPane("accounts", NONE, w);
    await act(async () => undefined);
    expect(screen.getByText("ohcal is off. Any existing calendar connections are kept.")).toBeTruthy();
    expect(screen.queryByText("No calendar account")).toBeNull();
  });

  it("shows that ohcal is off in the Settings menu", async () => {
    const w = mirror({ ...SAID, enabledAt: null });
    function Menu() {
      const menu = useCalendarPanes(false);
      return (
        <CalendarSettingsScope port={w.port} setup="none">
          <SettingsMenu menu={menu} current={null} go={() => {}} />
        </CalendarSettingsScope>
      );
    }
    mountFrame("#/cal/calendars", w, NONE, {
      entry: { places: { ...emptyPlaces(), calsettings: paneAt(Menu) } },
      words: settingsEn,
    });
    await act(async () => undefined);
    const accounts = screen.getByRole("button", { name: "Calendar accounts" });
    expect(within(accounts).getByText("Off")).toBeTruthy();
  });

  it("waits for calendar settings before offering Add", async () => {
    mountPane(
      "accounts",
      setupPort(async () => ["ics"]),
      mirror(),
    );
    await act(async () => undefined);
    expect(document.body.textContent).toContain("No calendar account");
    expect(screen.queryByRole("button", { name: "Add a calendar account" })).toBeNull();
  });

  it("says there is no account, and offers Add only where connecting has a door", async () => {
    mountPane("accounts", SHUT, mirror(SAID));
    await act(async () => undefined);
    expect(document.body.textContent).toContain("No calendar account");
    expect(screen.queryByRole("button", { name: /Add a calendar account/ })).toBeNull();
    cleanup();
    const { address } = mountPane(
      "accounts",
      setupPort(async () => ["ics"]),
      mirror(SAID),
    );
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: /Add a calendar account/ }));
    expect(address.writes.at(-1)?.next).toMatch(/cal-setup\?step=way&from=settings/);
  });
});

describe("View", () => {
  it("reads on mount and when a settings change lands, without re-reading for mail activity", async () => {
    const w = mirror(SAID);
    let current = SAID;
    const settings = vi.fn(async () => current);
    const unused = () => {
      throw new Error("unexpected calendar operation");
    };
    const port = calendarPortOf({
      engine: w.engine,
      settings,
      load: "none",
      held: w.port.held,
      clock: { now: Date.now, uuid: unused },
      transport: { writeCalendar: unused, retryCalendarWrite: unused, dismissCalendarWrite: unused },
    });
    function Reading() {
      const { said } = useSharedCalendarSettings()!;
      return <output>{said?.weekNumbers ? "On" : "Off"}</output>;
    }
    render(
      <CalendarSettingsScope port={port} setup="none">
        <Reading />
      </CalendarSettingsScope>,
    );
    await act(async () => undefined);
    expect(settings).toHaveBeenCalledTimes(1);
    await act(async () => {
      w.put("message_body", "letter", { state: "ready" });
    });
    expect(settings).toHaveBeenCalledTimes(1);

    current = { ...SAID, weekNumbers: true };
    await act(async () => {
      w.put("settings", "account", { updatedAt: UPDATED });
    });
    expect(settings).toHaveBeenCalledTimes(2);
    expect(screen.getByText("On")).toBeTruthy();
  });

  it("keeps one pending settings read while imported mail changes the mirror", async () => {
    const w = mirror(SAID);
    let finish!: (value: CalendarSettingsWire) => void;
    const pending = new Promise<CalendarSettingsWire>((resolve) => {
      finish = resolve;
    });
    const settings = vi.fn(() => pending);
    const port = { ...w.port, settings, settingsVersion: () => w.engine.store.stampOf("settings") };
    function Reading() {
      const { said } = useSharedCalendarSettings()!;
      return <output>{said?.weekNumbers ? "On" : "Off"}</output>;
    }
    render(
      <CalendarSettingsScope port={port} setup="none">
        <Reading />
      </CalendarSettingsScope>,
    );
    for (let index = 0; index < 3; index++) {
      await act(async () => {
        w.put("message_body", `letter-${index}`, { state: "ready" });
      });
    }
    expect(settings).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ...SAID, weekNumbers: true }));
    expect(screen.getByText("On")).toBeTruthy();
    expect(settings).toHaveBeenCalledTimes(1);
  });

  it("asks for the settings again by itself after a start without a network", async () => {
    vi.useFakeTimers();
    try {
      const settings = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("no network"))
        .mockResolvedValue({ ...SAID, weekNumbers: true });
      function Reading() {
        return <output>{useSharedCalendarSettings()!.said?.weekNumbers ? "On" : "Off"}</output>;
      }
      render(
        <CalendarSettingsScope port={{ ...mirror(SAID).port, settings }} setup="none">
          <Reading />
        </CalendarSettingsScope>,
      );
      await act(async () => undefined);
      expect(screen.getByText("Off")).toBeTruthy();
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      expect(screen.getByText("On")).toBeTruthy();
      await act(async () => vi.advanceTimersByTimeAsync(600_000));
      expect(settings).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers after a first calendar settings read fails with 503 db_busy", async () => {
    const w = mirror(SAID);
    const settings = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("db_busy"), { status: 503 }))
      .mockResolvedValue({ ...SAID, weekNumbers: true });
    const unused = () => {
      throw new Error("unexpected calendar operation");
    };
    const port = calendarPortOf({
      engine: w.engine,
      settings,
      load: "none",
      held: w.port.held,
      clock: { now: Date.now, uuid: unused },
      transport: { writeCalendar: unused, retryCalendarWrite: unused, dismissCalendarWrite: unused },
    });
    function Reading() {
      const { said } = useSharedCalendarSettings()!;
      return <output>{said?.weekNumbers ? "On" : "Off"}</output>;
    }
    render(
      <CalendarSettingsScope port={port} setup="none">
        <Reading />
      </CalendarSettingsScope>,
    );
    await act(async () => undefined);
    expect(settings).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("On")).toBeNull();
    for (let index = 0; index < 5; index++) {
      await act(async () => {
        w.put("message_body", `letter-${index}`, { state: "ready" });
      });
    }
    expect(screen.getByText("On")).toBeTruthy();
    expect(settings).toHaveBeenCalledTimes(2);
  });

  it("summarizes the saved view choices in Settings", async () => {
    const w = world();
    function Menu() {
      const menu = useCalendarPanes(true);
      return (
        <CalendarSettingsScope port={w.port} setup="none">
          <SettingsMenu menu={menu} current={null} go={() => {}} />
        </CalendarSettingsScope>
      );
    }
    mountFrame("#/cal/calendars", w, NONE, {
      entry: { places: { ...emptyPlaces(), calsettings: paneAt(Menu) } },
      words: settingsEn,
    });
    await act(async () => undefined);
    const row = screen.getByRole("button", { name: "View" });
    expect(within(row).getByText("Week · Monday")).toBeTruthy();
    expect(row.textContent).toContain("Studio");
    const accounts = screen.getByRole("button", { name: "Calendar accounts" });
    // The count stands at the row's end, and once more among the words a screen reader is told.
    expect(within(accounts).getByText("2", { selector: "time" })).toBeTruthy();
    expect(accounts.textContent).toContain("CalDAV");
    expect(accounts.textContent).toContain("iCloud");
  });

  it("says each value and draws no control where settings cannot be saved", async () => {
    mountPane("view", SHUT);
    await act(async () => undefined);
    expect(screen.getByText("Studio")).toBeTruthy();
    expect(screen.getByText("Off")).toBeTruthy();
    const main = document.querySelector(".fr-main") as HTMLElement;
    expect(within(main).queryByRole("switch")).toBeNull();
    expect(within(main).queryAllByRole("button")).toEqual([]);
  });

  it("saves the week's numbers and a second zone with one call each, and shows our server's answer", async () => {
    const port = setupPort(async () => [], {
      saveSettings: async (body) => ({ ...SAID, ...body }) as CalendarSettingsWire,
    });
    const saved: unknown[] = [];
    const counted: CalendarSetupPort = {
      ...port,
      saveSettings: async (body) => (
        saved.push(body),
        (port.saveSettings as Exclude<CalendarSetupPort["saveSettings"], "none">)(body)
      ),
    };
    mountPane("view", counted);
    await act(async () => undefined);
    await act(async () => fireEvent.click(screen.getByRole("switch", { name: "Week numbers" })));
    expect(saved).toEqual([{ weekNumbers: true }]);
    expect(
      (screen.getByRole("switch", { name: "Week numbers" }) as HTMLElement).getAttribute("aria-checked"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "None · Second time zone" }));
    fireEvent.change(screen.getByLabelText("Find a time zone"), { target: { value: "lisbon" } });
    await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: "Europe/Lisbon" })));
    expect(saved).toEqual([{ weekNumbers: true }, { secondZone: "Europe/Lisbon" }]);
    expect(screen.getByText("Europe/Lisbon")).toBeTruthy();
  });
});
