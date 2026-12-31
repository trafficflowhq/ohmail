/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_MS } from "@ohmail/app-logic/press/undo-window";
import { COLUMNS_KEY } from "@ohmail/app-logic/lists/column-store";
import { EngineContext, useEngine } from "@ohmail/app-logic/engine";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import type { OhmailEngine } from "@ohmail/client-engine";
import { Frame } from "../../src/frame/Frame.js";
import { FrameReports, useWindowReport } from "../../src/frame/WindowReports.js";
import {
  useConnectionFeed,
  FrameContext,
  useFrame,
  useNotice,
  useRailModel,
  useReport,
  useSelectionBar,
} from "../../src/frame/commands.js";
import type {
  CalendarEntry,
  FramePlaces,
  PaneProps,
  PlaceEntry,
  RailModel,
  StageEntry,
} from "../../src/frame/contract.js";
import { calendar as emptyCalendar } from "../../src/calendar/entry.js";
import { TextProvider } from "../../src/text/index.js";
import { fakeHost, NO_ENGINE, type FakeHostInput } from "../support/fake-host.js";
import { fakeAddress, fakeWindow, movable } from "../support/fake-window.js";
import type { HostConnectionState } from "../../src/host/index.js";
import { FRAME_WORDS } from "../support/frame-words.js";

const mounts = { today: 0 };
/** The frame's own word that the dock stands at its foot, which its sheets read in place of asking below it. */
const docked = () => document.querySelector(".fr-frame")!.hasAttribute("data-docked");
function Today({ route }: PaneProps) {
  useEffect(() => {
    mounts.today += 1;
  }, []);
  return <p>today at {route.place}</p>;
}
const today = (id: PlaceEntry["id"]): PlaceEntry => ({
  id,
  body: "today",
  rail: null,
  panes: { kind: "wide", Wide: Today },
});

function List({ route }: PaneProps) {
  useNotice({ kind: "trial", title: "Trial ends Wed 18 Nov" });
  const report = useReport();
  const { commands } = useFrame();
  return (
    <div>
      <p>the list of {route.place}</p>
      <button type="button" onClick={() => report("Parked", { action: "Undo", onAction: () => undefined })}>
        Park
      </button>
      <button type="button" onClick={() => commands.open("a1")}>
        Open
      </button>
    </div>
  );
}
function Reading({ route }: PaneProps) {
  return <p>reading {route.open ?? "nothing"}</p>;
}
const ohbox: PlaceEntry = {
  id: "ohbox",
  body: "ohbox",
  rail: { group: "main", icon: "ohbox", label: "title" },
  panes: { kind: "columns", List, Reading },
};
const firstRun: StageEntry = { id: "firstRun", Body: () => <p>first run</p> };

function mount(
  more: Partial<FakeHostInput> = {},
  places: Partial<FramePlaces> = { ohbox, news: today("news"), later: today("later") },
  wrap: (frame: ReactNode) => ReactNode = (frame) => frame,
) {
  const made = fakeHost({
    engine: NO_ENGINE,
    service: "self",
    scope: "acct-1",
    places,
    stages: { firstRun },
    ...more,
  });
  const view = render(
    <TextProvider
      locale="en"
      messages={{ ...FRAME_WORDS.en, ohbox: { title: "Ohbox" } }}
      timeZone="Europe/Zurich"
    >
      {wrap(<Frame host={made.host} />)}
    </TextProvider>,
  );
  return { ...made, view };
}

beforeEach(() => {
  mounts.today = 0;
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the frame", () => {
  it("draws a registered place's list and reading column, with its rail entry", () => {
    mount();
    expect(
      within(screen.getByRole("region", { name: "Messages" })).getByText("the list of ohbox"),
    ).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Reading" })).getByText("reading nothing")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Places" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ohbox" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("main")).toBeTruthy();
  });

  it("follows the address and writes it through the host's door alone", () => {
    const { address } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(address.writes).toEqual([{ next: "#/ohbox/m/a1", how: "push" }]);
    expect(screen.getByText("reading a1")).toBeTruthy();
    act(() => address.visit("#/reads"));
    expect(screen.getByText("today at news")).toBeTruthy();
  });

  it("keeps one mounted body for the places that share it", () => {
    const { address } = mount({ address: fakeAddress("#/reads") });
    act(() => address.visit("#/triage"));
    expect(screen.getByText("today at later")).toBeTruthy();
    expect(mounts.today).toBe(1);
  });

  it("shows a feature's notice in the rail's foot, and its report with Undo at the foot of the list", () => {
    mount();
    expect(screen.getByRole("status").textContent).toBe("Trial ends Wed 18 Nov");
    fireEvent.click(screen.getByRole("button", { name: "Park" }));
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("keeps the Away notice in one rail or bar slot outside the message list", () => {
    const title = "Away responder is on";
    const settings = vi.fn();
    function AwayList() {
      useNotice({ kind: "away", title, acts: [{ label: "Away settings", onPress: settings }] });
      return <p>the list of ohbox</p>;
    }
    const window = fakeWindow("desktop");
    mount({ window }, { ohbox: { ...ohbox, panes: { kind: "columns", List: AwayList, Reading } } });
    const check = (place: "rail" | "bar") => {
      const status = screen.getByRole("status");
      expect(status.textContent).toContain(title);
      expect(status.getAttribute("data-place")).toBe(place);
      const slot = status.closest(place === "rail" ? ".fr-railnotice" : ".fr-noticebar");
      expect(slot).not.toBeNull();
      expect(status.parentElement?.firstElementChild).toBe(status);
      expect(within(screen.getByRole("region", { name: "Messages" })).queryByText(title)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      return within(status).getByRole("button", { name: "Away settings" });
    };
    check("rail");
    act(() => window.resize(390, 844));
    fireEvent.click(check("bar"));
    expect(settings).toHaveBeenCalledOnce();
  });

  it("lays out again from the window with no reload: the body stays mounted and the root says the new device", () => {
    const window = fakeWindow("desktop");
    mount({ window, address: fakeAddress("#/reads") });
    expect(document.documentElement.getAttribute("data-device")).toBe("desktop");
    act(() => window.resize(719, 781, "coarse"));
    expect(document.documentElement.getAttribute("data-device")).toBe("fold");
    expect(document.documentElement.getAttribute("data-touch")).toBe("1");
    act(() => window.resize(390, 844));
    expect(document.documentElement.getAttribute("data-device")).toBe("phone");
    expect(screen.getByRole("button", { name: "Write" })).toBeTruthy();
    expect(mounts.today).toBe(1);
  });

  it("writes no word on the root again that a new height leaves as it was, and puts all of them back at the end", () => {
    const root = document.documentElement;
    const window = fakeWindow("phone");
    mount({ window, address: fakeAddress("#/reads") });
    const written = new MutationObserver(() => undefined);
    written.observe(root, { attributes: true });
    act(() => window.resize(390, 508));
    act(() => window.resize(390, 500));
    expect(written.takeRecords().map((record) => record.attributeName)).toEqual([]);
    act(() => window.resize(719, 781));
    expect(written.takeRecords().map((record) => record.attributeName)).toEqual(["data-device"]);
    written.disconnect();
    cleanup();
    expect(root.hasAttribute("data-device")).toBe(false);
    expect(root.hasAttribute("data-touch")).toBe(false);
  });

  it("on a phone's width shows the list alone, and the open letter over it", () => {
    const { address } = mount({ window: fakeWindow("phone") });
    expect(screen.queryByRole("region", { name: "Reading" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Reading" })).toBeNull();
    act(() => address.visit("#/ohbox/m/a1"));
    /* Over the list it covers, the letter is a modal dialog (point 67). */
    expect(screen.getByRole("dialog", { name: "Reading" }).textContent).toBe("reading a1");
    expect(screen.getByText("the list of ohbox")).toBeTruthy();
  });

  it("on a phone's width draws no dock while a letter is open, and draws it again when the letter closes", () => {
    const { address } = mount({ window: fakeWindow("phone") });
    expect(screen.getByRole("navigation", { name: "Places" })).toBeTruthy();
    expect(docked(), "the frame says it holds the dock").toBe(true);
    act(() => address.visit("#/ohbox/m/a1"));
    expect(screen.getByRole("dialog", { name: "Reading" }).textContent).toBe("reading a1");
    expect(
      screen.queryByRole("navigation", { name: "Places" }),
      "the dock stands over the letter",
    ).toBeNull();
    expect(docked(), "the frame says it holds a dock it no longer draws").toBe(false);
    expect(screen.queryByRole("button", { name: "Write" })).toBeNull();
    act(() => address.visit("#/ohbox"));
    expect(screen.getByRole("navigation", { name: "Places" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Write" })).toBeTruthy();
    expect(docked()).toBe(true);
  });

  it("draws a place's held reading column with nothing open, gives it the keys, and draws no dock on a phone", () => {
    const seen: { list: boolean[]; reading: boolean[] } = { list: [], reading: [] };
    function KeyedList({ keysHere }: PaneProps) {
      seen.list.push(keysHere);
      return <p>the drafts</p>;
    }
    function Writing({ keysHere }: PaneProps) {
      seen.reading.push(keysHere);
      return <p>a letter being written</p>;
    }
    const write: PlaceEntry = {
      id: "write",
      body: "drafts",
      rail: null,
      panes: { kind: "columns", List: KeyedList, Reading: Writing, holds: "always" },
    };
    for (const room of ["phone", "desktop"] as const) {
      seen.list.length = 0;
      seen.reading.length = 0;
      mount({ window: fakeWindow(room), address: fakeAddress("#/compose") }, { ohbox, write });
      /* On a phone the column stands over the list: a modal dialog (point 67); beside it, a region. */
      expect(
        screen.getByRole(room === "phone" ? "dialog" : "region", { name: "Reading" }).textContent,
        room,
      ).toBe("a letter being written");
      expect(seen.reading.at(-1), room).toBe(true);
      expect(seen.list.at(-1) ?? false, room).toBe(false);
      if (room === "phone")
        expect(
          screen.queryByRole("navigation", { name: "Places" }),
          "the dock stands over the letter",
        ).toBeNull();
      cleanup();
    }
  });

  it("on a phone's width draws no dock while a wide place's address carries an open letter (today's views)", () => {
    const { address } = mount({ window: fakeWindow("phone"), address: fakeAddress("#/reads/m/r1") });
    expect(screen.getByText("today at news")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Places" })).toBeNull();
    act(() => address.visit("#/reads"));
    expect(screen.getByRole("navigation", { name: "Places" })).toBeTruthy();
    expect(mounts.today).toBe(1);
  });

  it("on a phone's width draws no dock while a list's selection bar stands where it stood", () => {
    function Picking(pane: PaneProps) {
      const [picked, pick] = useState(false);
      useSelectionBar(picked);
      return (
        <div>
          <List {...pane} />
          <button type="button" onClick={() => pick(!picked)}>
            {picked ? "Clear" : "Select"}
          </button>
        </div>
      );
    }
    const places = { ohbox: { ...ohbox, panes: { kind: "columns", List: Picking, Reading } } } as const;
    const window = fakeWindow("phone");
    mount({ window }, places);
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(
      screen.queryByRole("navigation", { name: "Places" }),
      "the dock stands over the selection's bar",
    ).toBeNull();
    expect(docked(), "the frame says it holds a dock the selection's bar took the place of").toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByRole("navigation", { name: "Places" })).toBeTruthy();
    expect(docked()).toBe(true);
    /* Beside the columns the rail stands whatever is selected: the bar has its own place there. */
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    act(() => window.resize(719, 781, "coarse"));
    expect(screen.getByRole("navigation", { name: "Places" })).toBeTruthy();
  });

  it("keeps the upright dock and the rail at the side while a letter is open", () => {
    for (const room of ["fold", "land", "desktop"] as const) {
      mount({ window: fakeWindow(room), address: fakeAddress("#/ohbox/m/a1") });
      expect(screen.getByText("reading a1")).toBeTruthy();
      expect(screen.getByRole("navigation", { name: "Places" }), room).toBeTruthy();
      cleanup();
    }
  });

  it("hands a place the host's engine where no shell's provider stands, and the shell's where one does", () => {
    const hostEngine = { name: "the host's" } as unknown as OhmailEngine;
    const shellEngine = { name: "the shell's" } as unknown as OhmailEngine;
    function Reads() {
      return <p>engine: {(useEngine() as unknown as { name: string }).name}</p>;
    }
    const places = {
      ohbox: { ...ohbox, panes: { kind: "wide", Wide: Reads } },
    } satisfies Partial<FramePlaces>;
    mount({ engine: hostEngine }, places);
    expect(screen.getByText("engine: the host's")).toBeTruthy();
    cleanup();
    const made = fakeHost({ engine: hostEngine, service: "self", scope: "acct-1", places });
    render(
      <EngineContext.Provider
        value={{ engine: shellEngine, demo: false, serverDemo: false, sync: SYNC_SETTLED }}
      >
        <TextProvider locale="en" messages={FRAME_WORDS.en} timeZone="Europe/Zurich">
          <Frame host={made.host} />
        </TextProvider>
      </EngineContext.Provider>,
    );
    expect(screen.getByText("engine: the shell's")).toBeTruthy();
  });

  it("lays the list on one sheet of its own beside a rail, the notice on it beside an upright dock, and on the ground on a phone", () => {
    const window = fakeWindow("desktop");
    mount({ window });
    const sheet = () =>
      screen.getByRole("region", { name: "Messages" }).querySelector(".oh-sheet[data-kind='list']");
    expect(sheet()?.textContent).toContain("the list of ohbox");
    expect(sheet()?.querySelector("[role='status']")).toBeNull();
    act(() => window.resize(719, 781, "coarse"));
    expect(sheet()?.querySelector("[role='status']")?.getAttribute("data-place")).toBe("bar");
    expect(sheet()?.textContent).toContain("the list of ohbox");
    act(() => window.resize(390, 844));
    expect(sheet()).toBeNull();
    expect(screen.getByText("the list of ohbox")).toBeTruthy();
  });

  it("puts the notice in a bar over the list where no rail stands, and More opens the whole rail", () => {
    mount({ window: fakeWindow("phone") });
    expect(screen.getByRole("status").getAttribute("data-place")).toBe("bar");
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getAllByRole("navigation", { name: "Places" })).toHaveLength(2);
  });

  it("closes the phone rail when its current place is chosen again", () => {
    const { address } = mount({ window: fakeWindow("phone") });
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "More" })).getByRole("button", { name: "Ohbox" }),
    );
    expect(screen.queryByRole("dialog", { name: "More" })).toBeNull();
    expect(address.writes).toEqual([]);
  });

  for (const [width, height] of [
    [390, 844],
    [719, 900],
  ] as const) {
    it(`at ${width} the More sheet is modal: the keys go in and stay, what is behind is inert, and closing hands them back to More`, () => {
      const window = fakeWindow("desktop");
      mount({ window });
      act(() => window.resize(width, height));
      const more = screen.getByRole("button", { name: "More" });
      /* More opens a dialog, which says itself: More says only where the app stands (the reference's More). */
      expect(more.getAttribute("aria-expanded")).toBeNull();
      act(() => more.focus());
      fireEvent.click(more);
      const sheet = screen.getByRole("dialog", { name: "More" });
      expect(sheet.getAttribute("aria-modal")).toBe("true");
      expect(sheet.contains(document.activeElement), "the keys stayed on More beneath the sheet").toBe(true);
      expect(more.getAttribute("aria-expanded")).toBeNull();
      expect(more.closest("[inert]"), "the dock behind the sheet takes the keys").not.toBeNull();
      expect(
        screen.getByRole("main", { hidden: true }).closest("[inert]"),
        "the list behind the sheet takes the keys",
      ).not.toBeNull();
      const stops = within(sheet).getAllByRole("button").length;
      for (const shiftKey of [false, true]) {
        for (let i = 0; i < stops + 2; i += 1) {
          fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey });
          expect(
            sheet.contains(document.activeElement),
            `${shiftKey ? "Shift+Tab" : "Tab"} ${i + 1} left the sheet`,
          ).toBe(true);
        }
      }
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement, "Escape left the keys nowhere").toBe(more);
      expect(more.closest("[inert]")).toBeNull();
      expect(more.getAttribute("aria-expanded")).toBeNull();
      fireEvent.click(more);
      /* A press beside the sheet, on what it stands on. */
      fireEvent.pointerDown(document.querySelector("[data-scrim]")!);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement, "a press beside the sheet left the keys nowhere").toBe(more);
    });
  }

  it("a window notice survives setup and a mail Undo until dismissed", () => {
    function WindowNotice() {
      const report = useWindowReport()!;
      return (
        <button type="button" onClick={() => report("Window recovered", { dismiss: "Dismiss" })}>
          Recover
        </button>
      );
    }
    function WindowReports({ children }: { children: ReactNode }) {
      const [ready, setReady] = useState(false);
      return (
        <FrameReports>
          <WindowNotice />
          <button type="button" onClick={() => setReady(true)}>
            Finish setup
          </button>
          {ready ? children : null}
        </FrameReports>
      );
    }
    mount({}, undefined, (frame) => <WindowReports>{frame}</WindowReports>);
    fireEvent.click(screen.getByRole("button", { name: "Recover" }));
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Finish setup" }));
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Park" }));
    expect(screen.getByRole("button", { name: /Undo/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Window recovered")).toBeNull();
    expect(screen.getByRole("button", { name: /Undo/ })).toBeTruthy();
  });

  it("clears both the current and waiting mail reports when its account frame leaves", () => {
    function MailReports() {
      const report = useReport();
      return (
        <button
          type="button"
          onClick={() => {
            report("Archived", { action: "Undo", onAction: () => undefined });
            report("Mail action refused");
          }}
        >
          Report mail actions
        </button>
      );
    }

    function Window({ children }: { children: ReactNode }) {
      const [shown, show] = useState(true);
      return (
        <FrameReports>
          <button type="button" onClick={() => show(false)}>
            Leave the account
          </button>
          {shown ? children : null}
        </FrameReports>
      );
    }

    mount({}, { ohbox: { ...ohbox, panes: { kind: "wide", Wide: MailReports } } }, (frame) => (
      <Window>{frame}</Window>
    ));
    fireEvent.click(screen.getByRole("button", { name: "Report mail actions" }));
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Leave the account" }));
    expect(screen.queryByText("Archived")).toBeNull();
    expect(screen.queryByText("Mail action refused")).toBeNull();
  });

  it("shows a setup confirmation inside the active dialog", () => {
    function Pairing() {
      const report = useReport();
      return <button onClick={() => report("Link copied.")}>Copy pairing link</button>;
    }
    mount({ address: fakeAddress("#/first-run"), stages: { firstRun: { id: "firstRun", Body: Pairing } } });
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Copy pairing link" }));
    expect(dialog.getByRole("status").textContent).toBe("Link copied");
    expect(dialog.getByRole("status").querySelector(".oh-nowrap > .oh-dot")).not.toBeNull();
  });

  it("shows waiting setup feedback after a hidden keyed Undo expires", async () => {
    vi.useFakeTimers();
    function Mail() {
      const report = useReport();
      return (
        <button onClick={() => report("Parked", { action: "Undo", actionKey: "z", onAction: () => {} })}>
          Park
        </button>
      );
    }
    function Pairing() {
      const report = useReport();
      return <button onClick={() => report("Link copied.")}>Copy pairing link</button>;
    }
    const { address } = mount(
      { stages: { firstRun: { id: "firstRun", Body: Pairing } } },
      { ohbox: { ...ohbox, panes: { kind: "wide", Wide: Mail } } },
    );
    fireEvent.click(screen.getByRole("button", { name: /Park/ }));
    expect(screen.getByRole("button", { name: /Undo/ })).toBeTruthy();
    act(() => address.visit("#/first-run"));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: /Undo/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy pairing link" }));
    expect(within(dialog).queryByText("Link copied")).toBeNull();

    await act(async () => vi.advanceTimersByTime(UNDO_MS + 500));
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(within(dialog).getByRole("status").textContent).toBe("Link copied");
    expect(within(dialog).getByRole("status").querySelector(".oh-nowrap > .oh-dot")).not.toBeNull();
    expect(within(dialog).queryByRole("button", { name: /Undo/ })).toBeNull();
  });

  it("opens a registered stage over the app and holds the frame behind it inert", () => {
    mount({ address: fakeAddress("#/first-run") });
    expect(within(screen.getByRole("dialog")).getByText("first run")).toBeTruthy();
    expect(screen.getByRole("main", { hidden: true }).closest("[inert]")).not.toBeNull();
  });

  it("stamps the root's attributes and takes back only what it wrote", () => {
    document.documentElement.setAttribute("data-face", "mono");
    const { view } = mount();
    expect(document.documentElement.getAttribute("data-product")).toBe("mail");
    expect(document.documentElement.getAttribute("data-scheme")).toBe("light");
    view.unmount();
    expect(document.documentElement.getAttribute("data-face")).toBe("mono");
    expect(document.documentElement.hasAttribute("data-product")).toBe(false);
    document.documentElement.removeAttribute("data-face");
  });

  it("marks the look again after the mono look was tried and left, as after a reload", async () => {
    const root = document.documentElement;
    const { view } = mount();
    expect(root.getAttribute("data-face")).toBe("paper");
    // The theme provider's two writes: `mono`, and for the other look the attribute taken away.
    await act(async () => root.setAttribute("data-face", "mono"));
    expect(root.getAttribute("data-face")).toBe("mono");
    await act(async () => root.removeAttribute("data-face"));
    expect(root.getAttribute("data-face")).toBe("paper");
    view.unmount();
    expect(root.hasAttribute("data-face")).toBe(false);
  });

  it("stamps the root of the document it is drawn in, and leaves another document's alone", () => {
    const second = document.implementation.createHTMLDocument("second");
    const container = second.body.appendChild(second.createElement("div"));
    const made = fakeHost({
      engine: NO_ENGINE,
      service: "self",
      scope: "acct-1",
      places: { ohbox },
      stages: { firstRun },
    });
    const view = render(
      <TextProvider
        locale="en"
        messages={{ ...FRAME_WORDS.en, ohbox: { title: "Ohbox" } }}
        timeZone="Europe/Zurich"
      >
        <Frame host={made.host} />
      </TextProvider>,
      { container },
    );
    expect(second.documentElement.getAttribute("data-product")).toBe("mail");
    expect(second.documentElement.getAttribute("data-face")).toBe("paper");
    expect(document.documentElement.hasAttribute("data-product")).toBe(false);
    expect(document.documentElement.hasAttribute("data-face")).toBe(false);
    view.unmount();
    expect(second.documentElement.hasAttribute("data-product")).toBe(false);
  });

  it("keeps a width set on the desktop's handle once the drag rests, in the store every reader shares", () => {
    vi.useFakeTimers();
    mount();
    fireEvent.keyDown(screen.getByRole("separator", { name: "Sidebar width" }), { key: "ArrowRight" });
    expect(document.documentElement.style.getPropertyValue("--rail-w")).toBe("240px");
    act(() => vi.advanceTimersByTime(300));
    expect(JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? "null")).toEqual({ v: 1, rail: 240 });
    fireEvent.doubleClick(screen.getByRole("separator", { name: "Sidebar width" }));
    act(() => vi.advanceTimersByTime(0));
    expect(localStorage.getItem(COLUMNS_KEY)).toBeNull();
  });

  it("draws no handle where a finger is used", () => {
    mount({ window: fakeWindow("land") });
    expect(screen.queryAllByRole("separator")).toEqual([]);
  });

  it("draws today's rail from the model it is fed", () => {
    const go = vi.fn();
    const model: RailModel = {
      groups: [
        {
          id: "main",
          entries: [{ id: "reads", kind: "place", label: "News", icon: "news", count: "5", onPress: go }],
        },
      ],
      write: { label: "Compose", onPress: () => undefined },
      account: {
        name: "Lena",
        address: "lena@example.com",
        note: "1 mailbox",
        title: "Account",
        onPress: () => undefined,
      },
      pull: null,
    };
    function Fed(pane: PaneProps) {
      useRailModel(model);
      return <Today {...pane} />;
    }
    mount(
      { address: fakeAddress("#/reads") },
      { news: { id: "news", body: "today", rail: null, panes: { kind: "wide", Wide: Fed } } },
    );
    fireEvent.click(screen.getByRole("button", { name: "News 5" }));
    expect(go).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: /Compose/ })).toBeTruthy();
    // While today's rail is fed, its landmark keeps today's name: what a screen reader and the journeys find it by.
    expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
  });

  it("says the keys a fed rail names for writing and for an entry to a screen reader, and only while it names them", () => {
    const fed = movable<RailModel>({
      groups: [
        {
          id: "main",
          entries: [
            {
              id: "search",
              kind: "place",
              label: "Search",
              icon: "search",
              shortcut: "/",
              onPress: () => undefined,
            },
            { id: "history", kind: "place", label: "History", icon: "history", onPress: () => undefined },
          ],
        },
      ],
      write: { label: "Compose", shortcut: "c", onPress: () => undefined },
      account: null,
      pull: null,
    });
    function Fed(pane: PaneProps) {
      useRailModel(useSyncExternalStore(fed.subscribe, fed.read));
      return <Today {...pane} />;
    }
    mount(
      { address: fakeAddress("#/reads") },
      { news: { id: "news", body: "today", rail: null, panes: { kind: "wide", Wide: Fed } } },
    );
    const keys = (name: RegExp) => screen.getByRole("button", { name }).getAttribute("aria-keyshortcuts");
    expect(keys(/Compose/)).toBe("c");
    expect(keys(/^Search/)).toBe("/");
    expect(keys(/^History/)).toBeNull();
    act(() => fed.set({ ...fed.read(), write: { label: "Compose", onPress: () => undefined } }));
    expect(keys(/Compose/)).toBeNull();
  });

  it("says a fed rail's keys on the dock's Write and Search too, upright beside the columns, and Write at the foot", () => {
    const model: RailModel = {
      groups: [
        {
          id: "main",
          entries: [
            { id: "ohbox", kind: "place", label: "Ohbox", icon: "ohbox", onPress: () => undefined },
            {
              id: "search",
              kind: "place",
              label: "Search",
              icon: "search",
              shortcut: "/",
              onPress: () => undefined,
            },
          ],
        },
      ],
      write: { label: "Compose", shortcut: "c", onPress: () => undefined },
      account: null,
      pull: null,
    };
    function Fed(pane: PaneProps) {
      useRailModel(model);
      return <Today {...pane} />;
    }
    for (const room of ["fold", "phone"] as const) {
      mount(
        { window: fakeWindow(room), address: fakeAddress("#/reads") },
        { news: { id: "news", body: "today", rail: null, panes: { kind: "wide", Wide: Fed } } },
      );
      const dock = within(screen.getByRole("navigation", { name: "Places" }));
      expect(dock.getByRole("button", { name: "Write" }).getAttribute("aria-keyshortcuts"), room).toBe("c");
      /* At the foot every list has its own field: Search stays under More. */
      if (room === "phone") expect(dock.queryByRole("button", { name: "Search" }), room).toBeNull();
      else
        expect(dock.getByRole("button", { name: "Search" }).getAttribute("aria-keyshortcuts"), room).toBe(
          "/",
        );
      expect(dock.getByRole("button", { name: "More" }).getAttribute("aria-keyshortcuts"), room).toBeNull();
      cleanup();
    }
  });

  it("draws the rail again when only its feed changes, and leaves the wide pane and what stands in it alone", () => {
    const renders = { pane: 0 };
    /* Today's rail feeder: a part of its own in the pane, whose fold's flag is its own state, its model made once a flag. */
    function Feeder() {
      const [open, setOpen] = useState(true);
      const model = useMemo(
        (): RailModel => ({
          groups: [
            {
              id: "tags",
              entries: [
                { id: "tags", kind: "fold", label: "Tags", expanded: open, onPress: () => setOpen(!open) },
                ...(open
                  ? [
                      {
                        id: "t-1",
                        kind: "sub" as const,
                        label: "Receipts",
                        hue: 40,
                        onPress: () => undefined,
                      },
                    ]
                  : []),
              ],
            },
          ],
          write: null,
          account: null,
          pull: null,
        }),
        [open],
      );
      useRailModel(model);
      return null;
    }
    function Pane(pane: PaneProps) {
      renders.pane += 1;
      return (
        <>
          <Today {...pane} />
          <Feeder />
        </>
      );
    }
    mount(
      { address: fakeAddress("#/reads") },
      { news: { id: "news", body: "today", rail: null, panes: { kind: "wide", Wide: Pane } } },
    );
    const before = renders.pane;
    for (const shown of [false, true, false]) {
      fireEvent.click(screen.getByRole("button", { name: "Tags" }));
      expect(screen.queryByRole("button", { name: "Receipts" }) !== null).toBe(shown);
    }
    expect(renders.pane - before, "a press in the rail drew the wide pane again").toBe(0);
  });

  it("puts a fed entry among the dock's tabs by the place it names, whatever its own id", () => {
    const model: RailModel = {
      groups: [
        {
          id: "main",
          entries: [
            { id: "ohbox", kind: "place", label: "Ohbox", icon: "ohbox", onPress: () => undefined },
            {
              id: "reads",
              place: "news",
              kind: "place",
              label: "News",
              icon: "news",
              onPress: () => undefined,
            },
            { id: "triage-aside", kind: "place", label: "Parked", icon: "parked", onPress: () => undefined },
          ],
        },
      ],
      write: null,
      account: null,
      pull: null,
    };
    function Fed(pane: PaneProps) {
      useRailModel(model);
      return <Today {...pane} />;
    }
    mount(
      { window: fakeWindow("phone"), address: fakeAddress("#/reads") },
      { news: { id: "news", body: "today", rail: null, panes: { kind: "wide", Wide: Fed } } },
    );
    const dock = screen.getByRole("navigation", { name: "Places" });
    expect(within(dock).getByRole("button", { name: "News" })).toBeTruthy();
    expect(within(dock).queryByRole("button", { name: "Parked" })).toBeNull();
  });

  it("stands the fed rail in a box that carries the shell's key mark and draws nothing, at the side and over the app", () => {
    const model: RailModel = {
      groups: [
        {
          id: "main",
          entries: [{ id: "ohbox", kind: "place", label: "Ohbox", icon: "ohbox", onPress: () => undefined }],
        },
      ],
      write: null,
      account: null,
      pull: null,
      mark: "keys-here open",
    };
    function Fed(pane: PaneProps) {
      useRailModel(model);
      return <Today {...pane} />;
    }
    const window = fakeWindow("desktop");
    mount(
      { window, address: fakeAddress("#/reads") },
      { news: { id: "news", body: "today", rail: null, panes: { kind: "wide", Wide: Fed } } },
    );
    const rail = screen.getByRole("navigation", { name: "Main" });
    expect(rail.parentElement?.classList.contains("keys-here")).toBe(true);
    act(() => window.resize(390, 844));
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("navigation", { name: "Main" }).closest(".keys-here.open")).not.toBeNull();
  });

  it("marks a registered place's entry as a drop target by the place's id, as a fed one is", () => {
    mount();
    expect(
      screen.getByRole("button", { name: "Ohbox" }).closest<HTMLElement>("[data-rail-id]")?.dataset.railId,
    ).toBe("ohbox");
  });

  it("keeps today's drop targets on the rail it is fed: a pile by its id, a tag by its own", () => {
    const model: RailModel = {
      groups: [
        {
          id: "later",
          entries: [
            {
              id: "triage-aside",
              kind: "place",
              label: "Parked",
              icon: "parked",
              count: "2",
              onPress: () => undefined,
            },
          ],
        },
        {
          id: "tags",
          entries: [
            { id: "tags", kind: "fold", label: "Tags", expanded: true, onPress: () => undefined },
            { id: "t-7", kind: "sub", label: "Receipts 2026", hue: 36, onPress: () => undefined },
          ],
        },
      ],
      write: null,
      account: {
        name: "Lena",
        address: "lena@example.com",
        note: "",
        title: "Mailboxes",
        onPress: () => undefined,
      },
      pull: null,
    };
    function Fed(pane: PaneProps) {
      useRailModel(model);
      return <Today {...pane} />;
    }
    mount(
      { address: fakeAddress("#/reads") },
      { news: { id: "news", body: "today", rail: null, panes: { kind: "wide", Wide: Fed } } },
    );
    // The row a drag ends over finds its target with `closest`, as `drag-file.ts` does.
    const parked = screen.getByRole("button", { name: "Parked 2" });
    expect(parked.closest<HTMLElement>("[data-rail-id],[data-rail-tag-id]")?.dataset).toMatchObject({
      railId: "triage-aside",
    });
    const tag = screen.getByRole("button", { name: "Receipts 2026" });
    expect(tag.closest<HTMLElement>("[data-rail-id],[data-rail-tag-id]")?.dataset).toMatchObject({
      railTagId: "t-7",
    });
    expect(screen.getByRole("button", { name: "Tags" }).closest("[data-rail-tag-id]")).toBeNull();
  });

  it("at a phone's foot docks the app's four tabs, and leaves the other places behind More", () => {
    const place = (id: string, label: string) => ({
      id,
      kind: "place" as const,
      label,
      icon: "news" as const,
      onPress: () => undefined,
    });
    const model: RailModel = {
      groups: [
        {
          id: "main",
          entries: [
            place("ohbox", "Ohbox"),
            place("news", "News"),
            place("receipts", "Receipts"),
            place("screener", "Screener"),
            place("history", "History"),
            place("search", "Search"),
          ],
        },
      ],
      write: null,
      account: {
        name: "Lena",
        address: "lena@example.com",
        note: "1 mailbox",
        title: "Account",
        onPress: () => undefined,
      },
      pull: null,
    };
    function Fed(pane: PaneProps) {
      useRailModel(model);
      return <Today {...pane} />;
    }
    mount(
      { window: fakeWindow("phone"), address: fakeAddress("#/reads") },
      { news: { id: "news", body: "today", rail: null, panes: { kind: "wide", Wide: Fed } } },
    );
    const dock = screen.getByRole("navigation", { name: "Places" });
    expect(
      within(dock)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Ohbox", "Screener", "News", "Receipts", "More", "Write"]);
  });

  it("marks More current where the app stands on a place the dock does not show, and no fed entry is marked", () => {
    const model: RailModel = {
      groups: [
        {
          id: "main",
          entries: ["ohbox", "news", "receipts", "screener"].map((id) => ({
            id,
            kind: "place" as const,
            label: id,
            icon: "news" as const,
            onPress: () => undefined,
          })),
        },
      ],
      write: null,
      account: null,
      pull: null,
    };
    function Fed(pane: PaneProps) {
      useRailModel(model);
      return <Today {...pane} />;
    }
    const fed = { id: "trash", body: "today", rail: null, panes: { kind: "wide", Wide: Fed } } as const;
    const { address } = mount(
      { window: fakeWindow("phone"), address: fakeAddress("#/trash") },
      { trash: fed, news: { ...fed, id: "news" } },
    );
    const more = () => screen.getByRole("button", { name: "More" });
    expect(more().getAttribute("aria-current")).toBe("page");
    act(() => address.visit("#/reads"));
    expect(more().getAttribute("aria-current")).toBeNull();
  });

  it("says the connection today's views feed it", () => {
    const follow = vi.fn();
    const copyAsOf = new Date(Date.now() - 31 * 60_000).toISOString();
    function Feeding(pane: PaneProps) {
      useConnectionFeed({ mail: null, online: true, setupHref: null, copyAsOf, follow });
      return <Today {...pane} />;
    }
    const stale: HostConnectionState = {
      state: "stale",
      words: { title: "Computer quiet", detail: "Waiting.", link: null },
    };
    const quiet = movable<HostConnectionState | null>(stale);
    mount(
      { address: fakeAddress("#/reads"), hostConnection: quiet },
      { news: { id: "news", body: "today", rail: null, panes: { kind: "wide", Wide: Feeding } } },
    );
    expect(screen.queryAllByRole("status")).toEqual([]);
    const link = { label: "Open Mailboxes", href: "#/settings/mailboxes" };
    act(() => quiet.set({ ...stale, words: { ...stale.words, link } }));
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Computer quiet");
    expect(notice.textContent).not.toContain("Waiting.");
    fireEvent.click(within(notice).getByRole("button", { name: link.label }));
    expect(follow.mock.calls).toEqual([[link.href]]);
    act(() => quiet.set(null));
    expect(screen.queryAllByRole("status")).toEqual([]);
  });
  it("keeps what was typed in a pane while the window crosses 840 and 600 and back", () => {
    function Letter(pane: PaneProps) {
      return (
        <label>
          {`Letter at ${pane.route.place}`}
          <textarea />
        </label>
      );
    }
    const letterPlaces = {
      news: { id: "news", body: "today", rail: null, panes: { kind: "wide", Wide: Letter } },
    } as const;
    const made = mount({ address: fakeAddress("#/reads") }, letterPlaces);
    const box = () => screen.getByRole("textbox", { name: "Letter at news" }) as HTMLTextAreaElement;
    fireEvent.change(box(), { target: { value: "half a letter" } });
    for (const [width, pointer] of [
      [841, "coarse"],
      [719, "coarse"],
      [390, "coarse"],
      [719, "coarse"],
      [1440, "fine"],
    ] as const) {
      act(() => made.window.resize(width, undefined, pointer));
      expect(box().value).toBe("half a letter");
    }
  });
});

/** A calendar entry whose week and day are one body that says where it stands, and opens an event. */
function CalendarHere({ route }: PaneProps) {
  const { commands, product } = useFrame();
  return (
    <div>
      <p>{`calendar ${product} at ${route.place} ${route.sub ?? "today"} open ${route.open ?? "nothing"}`}</p>
      <button
        type="button"
        onClick={() => commands.event({ event: "ev-1", occurrence: null, day: "2026-11-18" })}
      >
        Open event
      </button>
      <button type="button" onClick={() => commands.event(null)}>
        Close event
      </button>
    </div>
  );
}
const calendarPlace = (id: "week" | "day"): PlaceEntry => ({
  id,
  body: "calendar",
  rail: null,
  panes: { kind: "wide", Wide: CalendarHere },
});
const someCalendar: CalendarEntry = {
  ...emptyCalendar,
  places: { ...emptyCalendar.places, week: calendarPlace("week"), day: calendarPlace("day") },
};
function OpensFromMail() {
  const { commands, product } = useFrame();
  return (
    <div>
      <p>{`mail ${product}`}</p>
      <button
        type="button"
        onClick={() => commands.event({ event: "ev-9", occurrence: "20261120T090000", day: "2026-11-20" })}
      >
        Open the meeting
      </button>
      <button
        type="button"
        onClick={() => {
          const event = { event: "ev-9", occurrence: "20261120T090000", day: "2026-11-20" } as const;
          commands.event(event);
          commands.event(event);
        }}
      >
        Open the meeting twice
      </button>
    </div>
  );
}
const mailThatOpens: PlaceEntry = {
  id: "ohbox",
  body: "ohbox",
  rail: null,
  panes: { kind: "wide", Wide: OpensFromMail },
};

describe("the calendar's places in the frame", () => {
  it("folds a calendar address back to mail's home where the host offers no calendar, never a blank frame", () => {
    for (const absent of [{ products: "both" as const }, { calendar: someCalendar }, {}]) {
      const { address } = mount(
        { address: fakeAddress("#/cal/week/2026-11-16"), ...absent },
        { ohbox: mailThatOpens },
      );
      expect(screen.getByText("mail mail")).toBeTruthy();
      expect(address.writes).toEqual([{ next: "#/ohbox", how: "replace" }]);
      cleanup();
    }
  });

  it("folds the calendar's setup back too where no calendar is offered", () => {
    const { address } = mount({ address: fakeAddress("#/cal/cal-setup") }, { ohbox: mailThatOpens });
    expect(address.writes).toEqual([{ next: "#/ohbox", how: "replace" }]);
  });

  it("draws the calendar's registered place where the host offers both products", () => {
    const { address } = mount(
      { address: fakeAddress("#/cal/week/2026-11-16"), calendar: someCalendar, products: "both" },
      { ohbox: mailThatOpens },
    );
    expect(screen.getByText("calendar cal at week 2026-11-16 open nothing")).toBeTruthy();
    expect(address.writes).toEqual([]);
  });

  it("opens and closes an event in the place it stands in", () => {
    const { address } = mount(
      { address: fakeAddress("#/cal/week/2026-11-16"), calendar: someCalendar, products: "both" },
      { ohbox: mailThatOpens },
    );
    fireEvent.click(screen.getByRole("button", { name: "Open event" }));
    expect(address.writes.at(-1)).toEqual({ next: "#/cal/week/2026-11-16/e/ev-1", how: "push" });
    expect(screen.getByText("calendar cal at week 2026-11-16 open ev-1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close event" }));
    expect(address.writes.at(-1)).toEqual({ next: "#/cal/week/2026-11-16", how: "push" });
  });

  it("does not add a second history entry when opening the same event twice", () => {
    const { address } = mount(
      { address: fakeAddress("#/cal/week/2026-11-16"), calendar: someCalendar, products: "both" },
      { ohbox: mailThatOpens },
    );
    const open = screen.getByRole("button", { name: "Open event" });
    fireEvent.click(open);
    act(() => {
      address.visit("#/cal/week/2026-11-16/e/ev-1");
    });
    fireEvent.click(open);
    expect(address.writes).toEqual([{ next: "#/cal/week/2026-11-16/e/ev-1", how: "push" }]);
  });

  it("opens an event from mail in the calendar's last place, at the event's day", () => {
    const { address } = mount(
      { address: fakeAddress("#/cal/day/2026-11-16"), calendar: someCalendar, products: "both" },
      { ohbox: mailThatOpens },
    );
    act(() => address.visit("#/ohbox"));
    fireEvent.click(screen.getByRole("button", { name: "Open the meeting" }));
    expect(address.writes.at(-1)).toEqual({
      next: "#/cal/day/2026-11-20/e/ev-9%4020261120T090000",
      how: "push",
    });
    expect(screen.getByText("calendar cal at day 2026-11-20 open ev-9@20261120T090000")).toBeTruthy();
  });

  it("opens an event from mail in the week where the calendar was never visited", () => {
    const { address } = mount({ calendar: someCalendar, products: "both" }, { ohbox: mailThatOpens });
    fireEvent.click(screen.getByRole("button", { name: "Open the meeting" }));
    expect(address.writes.at(-1)?.next).toBe("#/cal/week/2026-11-20/e/ev-9%4020261120T090000");
  });

  it("does nothing on an event where the host offers no calendar", () => {
    const { address } = mount({ calendar: someCalendar }, { ohbox: mailThatOpens });
    fireEvent.click(screen.getByRole("button", { name: "Open the meeting" }));
    expect(address.writes).toEqual([]);
  });
});

it("hands a mail link to the sibling writer once without leaving the phone event", () => {
  const writeDraft = vi.fn();
  const calendar = { ...someCalendar, writeDraft };
  const { address, view } = mount({
    window: fakeWindow("phone"),
    address: fakeAddress("#/cal/week/2026-11-16/e/ev-1"),
    calendar,
    products: "calendar",
  });
  const link = document.createElement("a");
  link.href = "mailto:?subject=Read%26reply";
  view.container.append(link);
  fireEvent.click(link);
  expect(writeDraft.mock.calls).toEqual([[expect.objectContaining({ subject: "Read&reply" })]]);
  expect(address.writes).toEqual([]);
  expect(screen.getByText("calendar cal at week 2026-11-16 open ev-1")).toBeTruthy();
});

it("uses the opening view once and returns to the calendar event after reading mail", () => {
  function ReturnToCalendar() {
    const opening = useContext(FrameContext)!.openingView!;
    const { commands } = useFrame();
    return (
      <button
        onClick={() => {
          opening.current = "week";
          commands.switchProduct("cal");
        }}
      >
        Return to calendar
      </button>
    );
  }
  const { address } = mount(
    { address: fakeAddress("#/ohbox"), calendar: someCalendar, products: "both" },
    { ohbox: { ...mailThatOpens, panes: { kind: "wide", Wide: ReturnToCalendar } } },
  );
  const enter = () => fireEvent.click(screen.getByRole("button", { name: "Return to calendar" }));
  enter();
  expect(screen.getByText("calendar cal at week today open nothing")).toBeTruthy();
  act(() => address.visit("#/cal/day/2026-11-16/e/ev-1"));
  act(() => address.visit("#/ohbox"));
  enter();
  expect(screen.getByText("calendar cal at day 2026-11-16 open ev-1")).toBeTruthy();
});
