/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PhoneCalendarWidgets } from "../web/src/page";

const mocks = vi.hoisted(() => {
  let release: (() => void) | undefined;
  let wait: Promise<void> | undefined;
  return {
    engine: { store: null },
    hold: () => (wait ??= new Promise<void>((resolve) => { release = resolve; })),
    reset: () => { wait = undefined; release = undefined; },
    release: () => release?.(),
  };
});

vi.mock("@ohmail/app/frame", () => ({}));
vi.mock("@ohmail/app/settings", () => ({}));
vi.mock("@ohmail/app/mail/start", () => ({}));
vi.mock("@ohmail/app/calsettings", () => ({}));
vi.mock("@ohmail/app/host", () => ({}));
vi.mock("@ohmail/app/text", () => ({}));
vi.mock("@ohmail/ui/base", () => ({}));
vi.mock("@ohmail/ui/theme", () => ({}));
vi.mock("../web/src/phone-language", () => ({}));
vi.mock("../web/src/calendar-device", () => ({}));
vi.mock("@ohmail/app-logic/notices/browser-channels", () => ({ useNoticesVersion: () => 0 }));
vi.mock("../web/src/notices", () => ({ storedWidgetChoices: () => ({}) }));
vi.mock("../web/src/calendar-record", () => ({
  calendarPublisher: () =>
    Object.assign(vi.fn(), {
      afterPublication: async (run: () => Promise<void>) => {
        await mocks.hold();
        await run();
      },
    }),
  snapshotFromMirror: () => null,
}));
vi.mock("@ohmail/app-logic/engine", () => ({
  useEngine: () => mocks.engine,
  useDerivedVersion: () => 0,
  useSyncStatus: () => ({ bootstrapping: false }),
}));
vi.mock("@ohmail/app-logic/session/session-truth", () => ({ useSessionDead: () => false }));

function makeWidgets(arrival: string) {
  let taken = false;
  return {
    send: vi.fn(async () => "kept" as const),
    clear: vi.fn(async () => "refused" as const),
    take: () => { if (taken) return null; taken = true; return arrival; },
    subscribe: () => () => {},
    open: vi.fn<(generation: string, zone: string) => Promise<void>>(async () => {}),
  };
}

afterEach(() => { cleanup(); mocks.reset(); });

it("opens a delayed tap in the zone now on screen", async () => {
  const arrival = "a".repeat(64) + "/e/meet/" + Date.UTC(2026, 10, 16, 23);
  const widgets = makeWidgets(arrival);
  const view = render(<PhoneCalendarWidgets scope="fixture" zone="UTC" widgets={widgets} revision={0} previewRevision={0} />);
  await act(async () => {});
  expect(widgets.open).not.toHaveBeenCalled();
  view.rerender(<PhoneCalendarWidgets scope="fixture" zone="Europe/Zurich" widgets={widgets} revision={0} previewRevision={0} />);
  await act(async () => {});
  expect(widgets.open).not.toHaveBeenCalled();
  await act(async () => { mocks.release(); });
  expect(widgets.open).toHaveBeenCalledTimes(1);
  expect(widgets.open).toHaveBeenCalledWith(arrival, "Europe/Zurich");
});

it("keeps the boot zone when the zone never changes", async () => {
  const arrival = "a".repeat(64) + "/e/meet/" + Date.UTC(2026, 10, 16, 23);
  const widgets = makeWidgets(arrival);
  render(<PhoneCalendarWidgets scope="fixture" zone="UTC" widgets={widgets} revision={0} previewRevision={0} />);
  await act(async () => {});
  expect(widgets.open).not.toHaveBeenCalled();
  await act(async () => { mocks.release(); });
  expect(widgets.open).toHaveBeenCalledTimes(1);
  expect(widgets.open).toHaveBeenCalledWith(arrival, "UTC");
});