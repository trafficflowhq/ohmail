/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PhonePage, type PhonePageProps } from "../web/src/page";

const mocks = vi.hoisted(() => ({
  chosen: null as string | null,
  wakes: new Set<(why: "foreground" | "push") => void>(),
}));

vi.mock("@ohmail/app/frame", () => ({ Frame: () => null }));
vi.mock("@ohmail/app/settings", () => ({ SessionFactors: { Provider: "div" } }));
vi.mock("@ohmail/app/mail/start", () => ({ useThemeLook: () => ({ face: "slate", scheme: "light" }) }));
vi.mock("@ohmail/app/calsettings", () => ({ CalendarDeviceContext: { Provider: "div" } }));
vi.mock("@ohmail/app/host", () => ({ NONE: "none" }));
vi.mock("@ohmail/app/text", () => ({ useText: () => (key: string) => key }));
vi.mock("@ohmail/ui/base", () => ({ Button: () => null, Empty: () => null }));
vi.mock("@ohmail/ui/theme", () => ({ ThemeProvider: () => null }));
vi.mock("../web/src/phone-language", () => ({
  PhoneLanguage: (props: { timeZone: string }) => <div>{props.timeZone}</div>,
}));
vi.mock("../web/src/calendar-device", () => ({ usePhoneCalendarDevice: () => ({ settings: { zone: mocks.chosen } }) }));
vi.mock("../web/src/device-zone", () => ({ deviceZone: () => "Europe/Zurich" }));
vi.mock("../web/src/notices", () => ({ PhoneNotices: () => null, storedWidgetChoices: () => ({}) }));
vi.mock("../web/src/calendar-record", () => ({
  calendarPublisher: () => Object.assign(vi.fn(), { afterPublication: async (run: () => Promise<void>) => run() }),
  snapshotFromMirror: () => null,
}));
vi.mock("../../src/calendar/mail-widget-projection", () => ({ mailWidgetRecord: () => null }));
vi.mock("@ohmail/app-logic/notices/browser-channels", () => ({ useNoticesVersion: () => 0 }));
vi.mock("@ohmail/app-logic/consent", () => ({ ConsentContext: { Provider: "div" }, useConsentRow: () => ({}) }));
vi.mock("@ohmail/app-logic/engine", () => ({
  EngineContext: { Provider: "div" },
  useEngine: () => ({}),
  useDerivedVersion: () => 0,
  useSyncStatus: () => ({ bootstrapping: false }),
}));
vi.mock("@ohmail/app-logic/session/session-truth", () => ({ useSessionDead: () => false }));
vi.mock("@ohmail/app-logic/session/sync-scheduler", () => ({ SYNC_BOOTSTRAPPING: { bootstrapping: true, failures: 0 } }));
vi.mock("@ohmail/app-logic/storage/durable", () => ({ localStorageDoor: () => ({}) }));
vi.mock("@ohmail/app-logic/text/text-size", () => ({ applyTextSize: () => {}, readTextSize: () => "" }));

vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
vi.stubGlobal("cancelAnimationFrame", vi.fn());

afterEach(() => {
  cleanup();
  mocks.wakes.clear();
  mocks.chosen = null;
});

function mountPage() {
  const props = {
    host: {
      session: { account: "a", scope: "a" },
      capabilities: { products: "calendar" },
      device: { appearance: {} },
      engine: {},
      wires: { calendar: "none", draftReply: "none" },
      signals: {
        wake: {
          subscribe(woke: (why: "foreground" | "push") => void) {
            mocks.wakes.add(woke);
            return () => { mocks.wakes.delete(woke); };
          },
        },
      },
    },
    language: "de",
    catalogue: {},
    timeZone: "UTC",
    sync: () => () => {},
    drawn: () => {},
    noticeChoices: () => ({}),
  } as unknown as PhonePageProps;
  return render(<PhonePage {...props} />);
}

function wakeForeground() {
  act(() => { for (const woken of [...mocks.wakes]) woken("foreground"); });
}

it("a foreground wake re-reads the automatic zone from the device", () => {
  mocks.chosen = null;
  const { container, unmount } = mountPage();
  expect(container.textContent).toBe("UTC");
  wakeForeground();
  expect(container.textContent).toBe("Europe/Zurich");
  unmount();
  expect(mocks.wakes.size).toBe(0);
});

it("an explicit zone stays chosen through a wake", () => {
  mocks.chosen = "Asia/Tokyo";
  const { container } = mountPage();
  expect(container.textContent).toBe("Asia/Tokyo");
  wakeForeground();
  expect(container.textContent).toBe("Asia/Tokyo");
});