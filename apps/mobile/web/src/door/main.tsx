/**
 * THE DOOR'S PAGE: the shell's second start page, run from the app's own files while no mailbox is open (the ways
 * in, the list of servers) and over an open one for its list. It has no scope, so it has no engine, no keeper and no
 * storage: it imports none of the scoped page's start (`../boot`), engine, kept stores or storage owner, and what it
 * draws it draws from what native last said. It asks native what it is, stands the doors' stage, and draws the page
 * its route names.
 */
import { useEffect, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { portalRenderer } from "@ohmail/ui/portal-renderer";
import { DoorStage, type DoorDevice } from "@ohmail/app/doors/stage";
import { NONE } from "@ohmail/app/host/contract";
import { browserWindowFacts } from "@ohmail/app/host/browser/window-facts";
import { TextProvider, type Messages, type Locale } from "@ohmail/app/text";
import { systemAppearance } from "../appearance";
import { deviceZone } from "../device-zone";
import { pagePort } from "../port";
import { createDoorBridge, type DoorBridge } from "./bridge";
import load, { recovery } from "./catalogue";
import { openCatalogue } from "../page-catalogue";
import { doorHandle, type DoorHandle } from "./handle";
import { keyboardRoom } from "./keyboard-room";
import { pages } from "./pages";

/** The document's own element: the stage stamps the look's attributes there and takes them back. */
function device(win: Window, appearance: DoorDevice["appearance"]): DoorDevice {
  const root = win.document.documentElement;
  return {
    window: browserWindowFacts(win),
    appearance,
    root: {
      read: (name) => root.getAttribute(name),
      write: (name, value) => {
        if (value === null) root.removeAttribute(name);
        else root.setAttribute(name, value);
      },
    },
  };
}

function Door({ door, made, locale, messages }: {
  door: DoorHandle; made: () => DoorDevice; locale: Locale; messages: Messages;
}) {
  const route = useSyncExternalStore(door.route.subscribe, door.route.read);
  useEffect(() => {
    // Told once, when the first frame has been drawn: native lifts its cover.
    const ready = door.config.erasedCalendarScopes === null ? { calendarPrepared: "unverified" as const } : {};
    const frame = requestAnimationFrame(() => void door.ask("ready", ready).catch(() => {}));
    return () => cancelAnimationFrame(frame);
  }, [door]);
  // The stage stands above the keyboard, so a step's press is never under it (the iPhone lays the page out under it).
  useEffect(() => keyboardRoom(window, door.facts.keyboard, document.documentElement), [door]);
  const Page = pages[route];
  return (
    <TextProvider locale={locale} messages={messages} timeZone={deviceZone()}>
      <DoorStage device={made}>{Page === NONE ? null : <Page door={door} />}</DoorStage>
    </TextProvider>
  );
}

async function start(bridge: DoorBridge, element: HTMLElement): Promise<void> {
  const appearance = systemAppearance(window, bridge);
  const config = await bridge.request("config", {});
  if (__OHMAIL_CALENDAR_DOOR__ && config.app === "ohcal" && config.erasedCalendarScopes !== null) {
    try {
      const { isKept } = await import("../../../src/shell/kept-families");
      for (let index = localStorage.length - 1; index >= 0; index--) {
        const key = localStorage.key(index);
        if (key !== null && isKept(key)) localStorage.removeItem(key);
      }
      const { prepareCalendarCopies } = await import("@ohmail/client-engine");
      await prepareCalendarCopies(undefined, async (scope, rows) => (await bridge.request("keepRows", {
        scope, legacy: true, deletes: [], puts: rows.map((row) => ({ type: row.type, id: row.id, json: JSON.stringify(row) })),
      })).kept, config.erasedCalendarScopes);
    } catch {
      await bridge.request("ready", { calendarPrepared: false });
      return;
    }
  }
  const catalogue = await openCatalogue(load, config.language, config.pad);
  const root = createRoot(element);
  if (!catalogue) {
    root.render(<p role="alert">{recovery[config.language]}</p>);
    await bridge.request("ready", config.erasedCalendarScopes === null ? { calendarPrepared: "unverified" } : {});
    return;
  }
  const { locale, messages } = catalogue;
  const door = doorHandle(bridge, config);
  let held: DoorDevice | null = null;
  root.render(
    <portalRenderer.Provider value={createPortal}>
      <Door door={door} locale={locale} messages={messages} made={() => (held ??= device(window, appearance))} />
    </portalRenderer.Provider>,
  );
}

const epoch = new URLSearchParams(location.search).get("epoch") ?? "";
const port = pagePort();
const element = document.getElementById("root");
if (port && epoch && element) void start(createDoorBridge(port, epoch), element);
