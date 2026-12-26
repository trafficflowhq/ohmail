/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import { calendarRecord, connectionRecord, mirror, mountFrame, setupPort } from "../calsetup/world.js";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const MINUTE = 60_000;
const stamp = (offset: number) => new Date(NOW + offset * MINUTE).toISOString();

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function openCalendar(nextPollAt: string, lastSyncedAt = stamp(-23 * 60)) {
  const w = mirror();
  w.put("calendar_connection", "other", connectionRecord({ id: "other", label: "Other account" }));
  w.put("calendar_connection", "conn-1", { ...connectionRecord({ lastSyncedAt }), nextPollAt });
  w.put("calendar", "cal-1", calendarRecord());
  return {
    w,
    ...mountFrame(
      "#/cal/week",
      w,
      setupPort(async () => []),
      { words: { ...settingsEn, viewError: frameEn.viewError } },
    ),
  };
}

describe("calendar connection notices", () => {
  it.each([
    [
      "calendar.example.org",
      false,
      "The server did not accept the username and password. Check them and the server address.",
    ],
    [
      "calendar.example.org",
      true,
      "The server did not accept the username and password. Check them and the server address.",
    ],
    ["caldav.icloud.com", true, /iCloud did not accept this sign-in/],
  ] as const)(
    "shows the sign-in guidance for %s (previously connected: %s)",
    async (serverHost, connected, guidance) => {
      const w = mirror();
      w.put(
        "calendar_connection",
        "conn-1",
        connectionRecord({
          serverHost,
          status: "reconnect",
          errorCode: "sign_in_refused",
          lastSyncedAt: connected ? stamp(-60) : null,
          updatedAt: stamp(-1),
        }),
      );
      if (connected) w.put("calendar", "cal-1", calendarRecord());
      const { address } = mountFrame(
        "#/cal/week",
        w,
        setupPort(async () => []),
        { words: settingsEn },
      );
      await act(async () => undefined);

      fireEvent.click(screen.getByRole("button", { name: "Open Calendars" }));
      await screen.findByRole("button", { name: /Studio account/, expanded: true });

      expect(address.read()).toContain("account=conn-1");
      expect(screen.getByText(guidance)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
    },
  );

  it("shows the next account that needs a sign-in once the first notice is hidden", async () => {
    const w = mirror();
    for (const [id, label] of [
      ["conn-1", "Studio account"],
      ["conn-2", "Home account"],
    ] as const)
      w.put(
        "calendar_connection",
        id,
        connectionRecord({
          id,
          label,
          status: "reconnect",
          errorCode: "sign_in_refused",
          updatedAt: stamp(-1),
        }),
      );
    mountFrame(
      "#/cal/week",
      w,
      setupPort(async () => []),
      { words: settingsEn },
    );
    await act(async () => undefined);
    const notice = () => screen.getByRole("button", { name: "Open Calendars" }).closest('[role="status"]');
    expect(notice()?.textContent).toContain("Studio account: Sign in again");
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    await act(async () => undefined);
    expect(notice()?.textContent).toContain("Home account: Sign in again");
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    await act(async () => undefined);
    expect(screen.queryByRole("button", { name: "Open Calendars" })).toBeNull();
  });

  it.each([
    ["caldav", "dav.studio.test", "dav.studio.test: Sign in again"],
    ["caldav", "caldav.icloud.com", "iCloud: Sign in again"],
    ["google", null, "Google: Sign in again"],
  ] as const)(
    "names a %s account without a name of its own by its server or its way",
    async (provider, serverHost, title) => {
      const w = mirror();
      w.put(
        "calendar_connection",
        "conn-1",
        connectionRecord({
          provider,
          serverHost,
          label: "",
          status: "reconnect",
          errorCode: "sign_in_refused",
          lastSyncedAt: null,
          updatedAt: stamp(-1),
        }),
      );
      mountFrame(
        "#/cal/week",
        w,
        setupPort(async () => []),
        { words: settingsEn },
      );
      await act(async () => undefined);
      const action = screen.getByRole("button", { name: "Open Calendars" });
      expect(action.closest('[role="status"]')?.textContent).toContain(title);
      fireEvent.click(action);
      expect(
        await screen.findByRole("button", { name: new RegExp(title.split(":")[0]!), expanded: true }),
      ).toBeTruthy();
    },
  );

  it("explains that Calendar will retry after a server moves its calendars", async () => {
    const w = mirror();
    w.put(
      "calendar_connection",
      "conn-1",
      connectionRecord({ status: "failing", errorCode: "host_changed", updatedAt: stamp(-1) }),
    );
    w.put("calendar", "cal-1", calendarRecord());
    mountFrame(
      "#/cal/week",
      w,
      setupPort(async () => []),
      { words: settingsEn },
    );
    await act(async () => undefined);

    fireEvent.click(screen.getByRole("button", { name: "Open Calendars" }));
    await screen.findByRole("button", { name: /Studio account/, expanded: true });

    expect(
      screen.getByText("The server moved its calendars to another address. It is tried again by itself."),
    ).toBeTruthy();
  });

  it("keeps a writable CalDAV calendar available while explaining that its connection failed", async () => {
    const w = mirror();
    w.put(
      "calendar_connection",
      "conn-1",
      connectionRecord({
        status: "failing",
        serverHost: "caldav.icloud.com",
        errorCode: null,
        updatedAt: stamp(-1),
      }),
    );
    w.put("calendar", "cal-1", calendarRecord({ access: "writer" }));
    mountFrame(
      "#/cal/week",
      w,
      setupPort(async () => []),
      { words: settingsEn },
    );
    await act(async () => undefined);
    const action = screen.getByRole("button", { name: "Open Calendars" });
    expect(action.closest('[role="status"]')?.textContent).toContain(
      "Studio account: Calendars can’t connect",
    );
    expect(screen.queryByRole("img", { name: "View only" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New event" }));
    expect(
      within(await screen.findByRole("dialog", { name: "New event" })).getByRole("textbox", {
        name: "New event",
      }),
    ).toBeTruthy();
  });

  it.each(["google", "microsoft"] as const)(
    "retains the notice delay for a failing %s connection",
    async (provider) => {
      const w = mirror();
      const put = (errorCode: "timeout" | null, updatedAt: string) =>
        w.put(
          "calendar_connection",
          "conn-1",
          connectionRecord({ provider, status: "failing", errorCode, updatedAt }),
        );
      put(null, stamp(-31));
      w.put("calendar", "cal-1", calendarRecord({ access: "writer" }));
      mountFrame(
        "#/cal/week",
        w,
        setupPort(async () => []),
        { words: settingsEn },
      );
      await act(async () => undefined);
      expect(screen.queryByRole("button", { name: "Open Calendars" })).toBeNull();
      act(() => put("timeout", stamp(-1)));
      expect(screen.queryByRole("button", { name: "Open Calendars" })).toBeNull();
      act(() => put("timeout", stamp(-31)));
      expect(
        screen.getByRole("button", { name: "Open Calendars" }).closest('[role="status"]')?.textContent,
      ).toContain("Studio account: Calendars can’t connect");
    },
  );

  it.each([
    ["23 hours after a successful check on a 24-hour schedule", stamp(60), stamp(-23 * 60)],
    ["at exactly 30 minutes overdue", stamp(-30), stamp(-60)],
    ["when a successful check followed the scheduled time", stamp(-31), stamp(-10)],
  ])("stays quiet %s", async (_label, due, checked) => {
    openCalendar(due, checked);
    await act(async () => undefined);
    expect(screen.queryByRole("button", { name: "Open Calendars" })).toBeNull();
  });

  it("names the account and opens its check details when the next check is 31 minutes overdue", async () => {
    const { address } = openCalendar(stamp(-31));
    await act(async () => undefined);
    const action = screen.getByRole("button", { name: "Open Calendars" });
    expect(action.closest('[role="status"]')?.textContent).toContain(
      "Studio account: Calendar check overdue",
    );
    expect(screen.getByRole("button", { name: "Hide" })).toBeTruthy();
    fireEvent.click(action);
    await act(async () => undefined);
    expect(address.read()).toContain("account=conn-1");
    expect(await screen.findByText("The scheduled calendar check is overdue")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Studio account/, description: /Overdue/ })).toBeTruthy();
    act(() => address.visit("#/cal/calendars"));
    const sections = await screen.findByRole("navigation", { name: "Settings sections" });
    expect(within(sections).getByRole("button", { name: "Calendar accounts" }).textContent).toContain(
      "Overdue",
    );
  });
});

it.each(["caldav", "icloud"] as const)("offers one way to renew an expired %s sign-in", async (way) => {
  const w = mirror();
  const port = setupPort(async () => [way]);
  const expired = connectionRecord({
    serverHost: way === "icloud" ? "caldav.icloud.com" : "dav.studio.test",
    status: "reconnect",
    errorCode: "sign_in_refused",
    lastSyncedAt: stamp(-60),
    updatedAt: stamp(-1),
  });
  w.put("calendar_connection", expired.id, expired);
  w.put("calendar", "cal-1", calendarRecord());
  mountFrame("#/cal/week", w, port, { words: settingsEn });
  fireEvent.click(await screen.findByRole("button", { name: "Open Calendars" }));
  const renew = await screen.findByRole("button", { name: "Sign in again" });
  await screen.findByRole("button", { name: /Studio account/, expanded: true });
  expect(screen.queryByText("Since")).toBeNull();
  expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
  fireEvent.click(renew);
  const user = await screen.findByLabelText(way === "icloud" ? "Apple Account email address" : "User name");
  expect(screen.queryByLabelText("The server’s address")).toBeNull();
  if (way === "caldav") expect(screen.getByRole("heading", { name: /dav\.studio\.test/ })).toBeTruthy();
  fireEvent.change(user, { target: { value: "artist" } });
  const field = screen.getByLabelText<HTMLInputElement>(/password/i);
  fireEvent.change(field, { target: { value: "replacement" } });
  fireEvent.click(screen.getByRole("button", { name: /Connect/ }));
  await screen.findByRole("heading", { name: "Reading your calendars" });
  expect(field.value).toBe("");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(port.signInAgain).toHaveBeenCalledTimes(1);
  expect(port.signInAgain).toHaveBeenCalledWith(expect.objectContaining({ connectionId: expired.id, way }));
  expect(port.connect).not.toHaveBeenCalled();
  act(() => w.put("calendar_connection", expired.id, { ...expired, updatedAt: stamp(1) }));
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect((await screen.findByLabelText<HTMLInputElement>(/password/i)).value).toBe("");
  fireEvent.change(screen.getByLabelText(/password/i), { target: { value: "renewed" } });
  fireEvent.click(screen.getByRole("button", { name: /Connect/ }));
  await screen.findByRole("heading", { name: "Reading your calendars" });
  act(() => w.put("calendar_connection", expired.id, connectionRecord({ updatedAt: stamp(2) })));
  expect(await screen.findByRole("heading", { name: "My calendars" })).toBeTruthy();
  expect(port.signInAgain).toHaveBeenCalledTimes(2);
});
