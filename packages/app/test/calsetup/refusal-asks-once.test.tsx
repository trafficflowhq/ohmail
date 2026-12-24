/** @vitest-environment jsdom */
/**
 * ONE PRESS IS ONE ASK, AND A REFUSAL IS NEVER ASKED AGAIN BY ITSELF: a second press while the first is out sends
 * nothing; a connection the mirror says was refused shows the refusal's sentence and calls nothing; a connection that
 * has not answered yet says it is still checking and never claims a failure.
 */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarSetupPort, ConnectAnswer } from "@ohmail/app-logic/calendar/setup";
import { calendarRecord, connectionRecord, mirror, mountFrame, setupPort } from "./world.js";

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const valueOf = (field: string | HTMLElement) =>
  (typeof field === "string"
    ? (screen.getByLabelText(field) as HTMLInputElement)
    : (field as HTMLInputElement)
  ).value;

const doors = (port: CalendarSetupPort) =>
  [
    port.connect,
    port.signInAgain,
    port.remove,
    port.check,
    port.setCalendar,
    port.saveSettings,
  ] as unknown as {
    mock: { calls: unknown[] };
  }[];

describe("a refused sign-in", () => {
  it("sends one ask for two presses while the first is out", async () => {
    let answer: (a: ConnectAnswer) => void = () => undefined;
    const connect = vi.fn(() => new Promise<ConnectAnswer>((resolve) => (answer = resolve)));
    const port = setupPort(async () => ["icloud"], { connect });
    mountFrame("#/cal/cal-setup?step=signin&way=icloud", mirror(), port);
    await act(async () => undefined);
    const fill = () => {
      fireEvent.change(screen.getByLabelText("Apple Account email address"), {
        target: { value: "a@b.test" },
      });
      fireEvent.change(screen.getByLabelText("App-specific password"), { target: { value: "x" } });
    };
    fill();
    fireEvent.click(screen.getByRole("button", { name: /Connect/ }));
    fill();
    fireEvent.click(screen.getByRole("button", { name: /Asking/ }));
    fireEvent.keyDown(screen.getByLabelText("App-specific password"), { key: "Enter" });
    expect(connect).toHaveBeenCalledTimes(1);
    await act(async () => answer({ kind: "refused", fault: "sign_in_refused" }));
    expect(screen.getByText(/iCloud did not accept this sign-in/)).toBeTruthy();
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "icloud",
      [
        ["Apple Account email address", "person"],
        ["App-specific password", "secret"],
      ],
      /iCloud did not accept this sign-in/,
    ],
    [
      "caldav",
      [
        ["The server’s address", "server"],
        ["User name", "person"],
        ["Password", "secret"],
      ],
      /The server did not accept the username and password\. Check them and the server address\./,
    ],
    ["ics", [["The calendar’s address", "feed"]], /This calendar asks for a sign-in\./],
  ] as const)("shows the refused sign-in for %s", async (way, fields, sentence) => {
    const port = setupPort(async () => [way], {
      connect: vi.fn(async () => ({ kind: "refused", fault: "sign_in_refused" }) as const),
    });
    mountFrame(`#/cal/cal-setup?step=signin&way=${way}`, mirror(), port);
    await act(async () => undefined);
    for (const [label, value] of fields)
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: /Connect/ }));
    await act(async () => undefined);
    expect(screen.getByText(sentence)).toBeTruthy();
  });

  it("keeps the server and the user name after a refused password, and empties only the password", async () => {
    const port = setupPort(async () => ["caldav"], {
      connect: vi.fn(async () => ({ kind: "refused", fault: "sign_in_refused" }) as const),
    });
    mountFrame("#/cal/cal-setup?step=signin&way=caldav", mirror(), port);
    await act(async () => undefined);
    fireEvent.change(screen.getByLabelText("The server’s address"), { target: { value: "dav.studio.test" } });
    fireEvent.change(screen.getByLabelText("User name"), { target: { value: "mila" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: /Connect/ }));
    await act(async () => undefined);
    expect(screen.getByText(/The server did not accept the username and password/)).toBeTruthy();
    expect(valueOf("The server’s address")).toBe("dav.studio.test");
    expect(valueOf("User name")).toBe("mila");
    expect(valueOf("Password")).toBe("");
  });

  it.each([
    [
      "caldav",
      [
        ["The server’s address", "dav.studio.test"],
        ["User name", "mila"],
      ],
    ],
    ["icloud", [["Apple Account email address", "mila@studio.test"]]],
  ] as const)(
    "brings back the %s server and user name when Try again follows a refusal found while reading",
    async (way, kept) => {
      const world = mirror();
      const port = setupPort(async () => [way]);
      mountFrame(`#/cal/cal-setup?step=signin&way=${way}`, world, port);
      await act(async () => undefined);
      for (const [label, value] of kept)
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
      fireEvent.change(screen.getByLabelText(/password/i), { target: { value: "wrong" } });
      fireEvent.click(screen.getByRole("button", { name: /Connect/ }));
      await act(async () => undefined);
      const id = (vi.mocked(port.connect).mock.calls[0]![0] as { connectionId: string }).connectionId;
      act(() =>
        world.put(
          "calendar_connection",
          id,
          connectionRecord({ id, status: "reconnect", errorCode: "sign_in_refused", lastSyncedAt: null }),
        ),
      );
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
      await act(async () => undefined);
      for (const [label, value] of kept) expect(valueOf(label)).toBe(value);
      expect(valueOf(screen.getByLabelText(/password/i))).toBe("");
    },
  );

  it("keeps what was typed when only the password is missing", async () => {
    const port = setupPort(async () => ["icloud"]);
    mountFrame("#/cal/cal-setup?step=signin&way=icloud", mirror(), port);
    await act(async () => undefined);
    fireEvent.change(screen.getByLabelText("Apple Account email address"), {
      target: { value: "mila@studio.test" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Connect/ }));
    expect(port.connect).not.toHaveBeenCalled();
    expect(screen.getByText("Every blank needs filling. Nothing was sent.")).toBeTruthy();
    expect(valueOf("Apple Account email address")).toBe("mila@studio.test");
    expect(document.activeElement).toBe(screen.getByLabelText("App-specific password"));
  });

  it("shows the mirror's refusal of a connection and calls nothing until Try again is pressed", async () => {
    const world = mirror();
    world.put(
      "calendar_connection",
      "conn-1",
      connectionRecord({ status: "reconnect", errorCode: "sign_in_refused" }),
    );
    const port = setupPort(async () => ["icloud"]);
    const { address } = mountFrame(
      "#/cal/cal-setup?step=calendars&way=icloud&connection=conn-1&from=settings",
      world,
      port,
    );
    await act(async () => undefined);
    expect(
      screen.getByText(
        /Apple Account email address at appleid\.apple\.com.*app-specific password created there/,
      ),
    ).toBeTruthy();
    expect(doors(port).every((door) => door.mock.calls.length === 0)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => undefined);
    expect(address.writes.at(-1)?.next).toMatch(/step=signin&way=icloud&again=conn-1&from=settings/);
    expect(doors(port).every((door) => door.mock.calls.length === 0)).toBe(true);
  });

  it.each([
    ["caldav", /The server did not accept the username and password/],
    ["ics", /This calendar asks for a sign-in/],
  ] as const)("shows the %s refusal during the first read", async (way, sentence) => {
    const world = mirror();
    world.put(
      "calendar_connection",
      "conn-1",
      connectionRecord({ status: "reconnect", errorCode: "sign_in_refused" }),
    );
    mountFrame(
      `#/cal/cal-setup?step=calendars&way=${way}&connection=conn-1`,
      world,
      setupPort(async () => [way]),
    );
    await act(async () => undefined);
    expect(screen.getByText(sentence)).toBeTruthy();
  });

  it("says it is still checking while nothing has answered, and follows the calendars when they arrive", async () => {
    const world = mirror();
    world.put("calendar_connection", "conn-1", connectionRecord({ lastSyncedAt: null }));
    mountFrame(
      "#/cal/cal-setup?step=calendars&way=caldav&connection=conn-1",
      world,
      setupPort(async () => ["caldav"]),
    );
    await act(async () => undefined);
    expect(screen.getByRole("heading", { name: "Reading your calendars" })).toBeTruthy();
    expect(screen.queryByText(/Nothing was connected/)).toBeNull();
    act(() => world.put("calendar", "cal-1", calendarRecord()));
    expect(screen.getByRole("heading", { name: "My calendars" })).toBeTruthy();
    expect(screen.getByText("Studio")).toBeTruthy();
  });
});
