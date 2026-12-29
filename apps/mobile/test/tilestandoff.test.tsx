/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PhoneCalendarWidgets } from "../web/src/page";

const mocks = vi.hoisted(() => {
  let release: (() => void) | undefined;
  let wait: Promise<void> | undefined;
  return {
    engine: { store: null },
    sync: { bootstrapping: false, refused: false },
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
  useSyncStatus: () => mocks.sync,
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

afterEach(() => { cleanup(); mocks.reset(); mocks.sync.refused = false; });

it("discards a held tap when the phone refuses while publication waits", async () => {
  const arrival = "a".repeat(64) + "/invitations";
  const widgets = makeWidgets(arrival);
  const view = render(<PhoneCalendarWidgets scope="fixture" zone="UTC" widgets={widgets} revision={0} previewRevision={0} />);
  await act(async () => {});
  expect(widgets.open).not.toHaveBeenCalled();
  mocks.sync.refused = true;
  view.rerender(<PhoneCalendarWidgets scope="fixture" zone="UTC" widgets={widgets} revision={0} previewRevision={0} />);
  await act(async () => {});
  mocks.sync.refused = false;
  view.rerender(<PhoneCalendarWidgets scope="fixture" zone="UTC" widgets={widgets} revision={0} previewRevision={0} />);
  await act(async () => {});
  await act(async () => { mocks.release(); });
  expect(widgets.open).not.toHaveBeenCalled();
});

it("discards a held tap when the page goes away before publication ends", async () => {
  const arrival = "a".repeat(64) + "/invitations";
  const widgets = makeWidgets(arrival);
  const view = render(<PhoneCalendarWidgets scope="fixture" zone="UTC" widgets={widgets} revision={0} previewRevision={0} />);
  await act(async () => {});
  expect(widgets.open).not.toHaveBeenCalled();
  view.unmount();
  await act(async () => { mocks.release(); });
  expect(widgets.open).not.toHaveBeenCalled();
});

it("still opens a held tap when only the revision moves while waiting", async () => {
  const arrival = "a".repeat(64) + "/invitations";
  const widgets = makeWidgets(arrival);
  const view = render(<PhoneCalendarWidgets scope="fixture" zone="UTC" widgets={widgets} revision={0} previewRevision={0} />);
  await act(async () => {});
  expect(widgets.open).not.toHaveBeenCalled();
  view.rerender(<PhoneCalendarWidgets scope="fixture" zone="UTC" widgets={widgets} revision={1} previewRevision={0} />);
  await act(async () => {});
  await act(async () => { mocks.release(); });
  expect(widgets.open).toHaveBeenCalledTimes(1);
  expect(widgets.open).toHaveBeenCalledWith(arrival, "UTC");
});