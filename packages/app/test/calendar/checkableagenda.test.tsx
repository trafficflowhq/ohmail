/**
 * WHAT THE TEST ASKS: Check now calls only the connections that can still be checked — never one
 * reconnecting or being removed — and says nothing when a stopped one refuses.
 */
/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TextProvider } from "../../src/text/index.js";
import { CalendarCheckScope, useCalendarCheck } from "../../src/calendar/check.js";
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };

const report = vi.hoisted(() => vi.fn());
const mock = vi.hoisted(() => ({
  connections: [] as { id: string; provider: string; status: string }[],
  check: vi.fn(),
  calls: [] as string[],
}));

vi.mock("../../src/frame/commands.js", () => ({ useReport: () => report }));
vi.mock("../../src/calsetup/index.js", () => ({
  useCalendarMirror: () => ({ connections: mock.connections }),
  useSetupPort: () => ({ check: (id: string) => mock.check(id) }),
}));

function Press() {
  const check = useCalendarCheck()!;
  return (
    <button type="button" onClick={() => check.run()}>
      {check.busy ? "busy" : "idle"}
    </button>
  );
}

function tree() {
  return (
    <TextProvider locale="en" messages={calsettingsEn} timeZone="UTC">
      <CalendarCheckScope>
        <Press />
      </CalendarCheckScope>
    </TextProvider>
  );
}

beforeEach(() => {
  mock.calls = [];
  mock.check.mockReset();
  mock.check.mockImplementation((id: string) => {
    mock.calls.push(id);
    return id === "conn-reconnect" || id === "conn-removing"
      ? Promise.reject({ retryable: false })
      : Promise.resolve();
  });
});

afterEach(() => {
  cleanup();
  report.mockClear();
  mock.connections = [];
});

it("asks only the connections that can be checked, and stays quiet when a stopped one refuses", async () => {
  mock.connections = [
    { id: "conn-active", provider: "google", status: "current" },
    { id: "conn-reconnect", provider: "google", status: "reconnect" },
    { id: "conn-removing", provider: "google", status: "removing" },
    { id: "conn-failing", provider: "google", status: "failing" },
  ];
  const view = render(tree());
  await act(async () => {
    fireEvent.click(view.getByRole("button"));
  });
  await vi.waitFor(() => expect(view.getByRole("button").textContent).toBe("idle"));
  expect(mock.calls).toEqual(["conn-active", "conn-failing"]);
  expect(report).not.toHaveBeenCalled();
});

it("reports the refusal of a checked connection that cannot be checked now", async () => {
  mock.connections = [{ id: "conn-active", provider: "google", status: "current" }];
  mock.check.mockImplementation((id: string) => {
    mock.calls.push(id);
    return Promise.reject({ retryable: false });
  });
  const view = render(tree());
  await act(async () => {
    fireEvent.click(view.getByRole("button"));
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith("Not checked."));
  expect(report).toHaveBeenCalledTimes(1);
  expect(mock.calls).toEqual(["conn-active"]);
  expect(view.getByRole("button").textContent).toBe("idle");
});
