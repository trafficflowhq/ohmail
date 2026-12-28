import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from "react";
import { ariaShortcut, chordKeys, useKeyBindings, useModGlyph } from "@ohmail/app-logic/keys";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { mintDetachedComposer, stageComposeWindowDraft } from "@ohmail/app-logic/writing/compose";
import type { LinkedDraft } from "../host/signals.js";
import type { FrameHost, Route } from "./contract.js";
import { productOf } from "./product.js";
import type { ReportSlotApi } from "./report-slot.js";
import { useText, type Text } from "../text/index.js";
import { useResultText } from "../text/use-result-text.js";
import { FrameContext } from "./commands.js";

export const OPEN_WINDOW_CHORD = "mod+shift+.";

/**
 * How long "the window could not open" is said. It is the answer to the press that asked for the window, so it
 * passes by itself: the press is still there to be pressed again, and a Dismiss would give nothing back.
 */
export const WINDOW_REFUSED_MS = 6000;

/** The refusal of a window that did not open, in the translator on screen when it lands. */
function refusalWords(words: Text, web: boolean): string {
  return words(web ? "windows.popupsBlocked" : "windows.openFailed");
}

export type WindowTarget =
  | { kind: "settings"; route?: string }
  | { kind: "mail"; route?: string }
  | { kind: "cal"; id?: string; route?: string }
  | { kind: "reader"; id: string; route?: "#/trash" }
  | { kind: "compose"; id: string; files?: true };

export type SecondaryWindow = WindowTarget & { owner: string };

const WINDOW_KIND = "window";
const WINDOW_OWNER = "windowOwner";
const WINDOW_ID = "windowId";

export function secondaryWindowAt(url: URL): SecondaryWindow | null {
  const kind = url.searchParams.get(WINDOW_KIND);
  const owner = url.searchParams.get(WINDOW_OWNER);
  if (!owner || owner.length > 180) return null;
  const id = url.searchParams.get(WINDOW_ID);
  if (kind === "mail") return { kind, owner };
  if (kind === "cal") return id && id.length <= 180 ? { kind, owner, id } : { kind, owner };
  if (kind === "reader" && id && id.length <= 180)
    return url.hash === "#/trash" ? { kind, owner, id, route: "#/trash" } : { kind, owner, id };
  if (kind === "compose" && id && /^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return { kind, owner, id, ...(url.searchParams.get("windowFiles") === "1" ? { files: true } : {}) };
  }
  return null;
}

export interface WindowOpening {
  readonly open: (files?: boolean) => boolean | Promise<boolean>;
  readonly cancel: () => void;
}

export type ReserveWindow = (target: SecondaryWindow) => WindowOpening | null;
export type FocusComposer = (owner: string, id: string) => boolean | Promise<boolean>;

type WindowHost = {
  reserve: ReserveWindow;
  current: SecondaryWindow | null;
  close: () => void;
  focusComposer?: FocusComposer;
  title: (value: string) => void;
};

const Windows = createContext<WindowHost | null>(null);

export function WindowHostProvider({ host, children }: { host: WindowHost | null; children: ReactNode }) {
  return <Windows.Provider value={host}>{children}</Windows.Provider>;
}

export function useWindowHost() {
  return useContext(Windows);
}

export function useReaderWindowActions(host: FrameHost, report: ReportSlotApi["report"]) {
  const windows = useWindowHost();
  const t = useText("frame");
  const resultWords = useResultText(t);
  const scope = host.session.scope;
  const current = windows?.current;
  const desktop = host.device.build.surface === "desktop";
  const web = host.device.build.surface === "web";
  const open = useCallback(
    (target: WindowTarget, letter?: LinkedDraft) => {
      if (!windows || scope === null) return false;
      const refused = () => report(refusalWords(resultWords.current, web), { duration: WINDOW_REFUSED_MS });
      const opening = windows.reserve({ ...target, owner: scope });
      if (!opening) {
        refused();
        return true;
      }
      const remove =
        letter && target.kind === "compose" ? stageComposeWindowDraft(scope, target.id, letter) : undefined;
      if (letter && !remove) {
        opening.cancel();
        report(t("windows.draftStayed"));
        return true;
      }
      const fail = () => {
        remove?.();
        opening.cancel();
        refused();
      };
      try {
        void Promise.resolve(opening.open()).then((ok) => {
          if (!ok) fail();
        }, fail);
      } catch {
        fail();
      }
      return true;
    },
    [windows, scope, web, report, t, resultWords],
  );
  return useMemo(
    () =>
      current
        ? {
            go(next: Route, before: Route, fragment: string) {
              if (
                desktop &&
                (next.place === "settings" || next.place === "calsettings" || next.stage?.id === "calSetup")
              )
                return open({ kind: "settings", route: fragment });
              if (current.kind !== "reader") return false;
              const leavesLetter =
                next.place !== before.place ||
                next.sub !== before.sub ||
                (next.open !== null && next.open !== before.open) ||
                next.stage !== null;
              return leavesLetter && open({ kind: productOf(next.place), route: fragment });
            },
            write(letter?: LinkedDraft) {
              return (
                current.kind === "reader" && open({ kind: "compose", id: mintDetachedComposer() }, letter)
              );
            },
          }
        : null,
    [current, desktop, open],
  );
}

export function useProductWindowTitle(host: WindowHost | null, product: "mail" | "cal") {
  useEffect(() => {
    if (host?.current?.kind === "mail" || host?.current?.kind === "cal") {
      host.title(product === "cal" ? "ohcal" : "ohmail");
    }
  }, [host, product]);
}

export function useOpenWindow(allowSmall = false) {
  const windows = useWindowHost();
  const frame = useContext(FrameContext)?.api;
  const words = useText("frame");
  const resultWords = useResultText(words);
  const mod = useModGlyph();
  const supported =
    frame &&
    windows &&
    (allowSmall || (frame.plan.device !== "phone" && frame.plan.size !== "compact")) &&
    frame.host.session.scope !== null &&
    (frame.host.device.build.surface === "web" || frame.host.device.build.surface === "desktop");
  if (!supported) return null;
  const failed = () =>
    frame.report(refusalWords(resultWords.current, frame.host.device.build.surface === "web"), {
      duration: WINDOW_REFUSED_MS,
    });
  const reserve = (target: WindowTarget) => {
    const opening = windows.reserve({ ...target, owner: frame.host.session.scope! });
    if (opening === null) failed();
    return opening;
  };
  return {
    label: words("windows.open"),
    shortcut: ariaShortcut(OPEN_WINDOW_CHORD, mod),
    keyHint: chordKeys(OPEN_WINDOW_CHORD, mod).join(""),
    reserve,
    open: async (target: WindowTarget) => {
      const opening = reserve(target);
      if (opening === null) return;
      try {
        if (await opening.open()) return;
      } catch {
        // The window can close while the shell is opening it.
      }
      opening.cancel();
      failed();
    },
  };
}

export function useMessageWindow(id: string | undefined) {
  const windows = useOpenWindow();
  const current = useWindowHost()?.current;
  const place = useContext(FrameContext)?.api.route.place;
  if (!windows || !id || (current?.kind === "reader" && current.id === id)) return undefined;
  return {
    label: windows.label,
    shortcut: windows.shortcut,
    keyHint: windows.keyHint,
    onPress: () => windows.open(readerTarget(id, place)),
  };
}

/**
 * A list's rows' own window, as one function a list hands its rows: a row's double press opens its letter in a
 * window of its own. The same function while the windows and the place stand, so a row held while it draws the same
 * is not drawn again for it.
 */
export function useMessageWindowOf(): (id: string) => (() => void) | undefined {
  const windows = useOpenWindow();
  const current = useWindowHost()?.current;
  const place = useContext(FrameContext)?.api.route.place;
  const open = useStableCallback((id: string) => void windows?.open(readerTarget(id, place)));
  const can = windows !== null;
  const shown = current?.kind === "reader" ? current.id : null;
  return useMemo(
    () => (id: string) => (!can || id === shown ? undefined : () => open(id)),
    [can, shown, open],
  );
}

function readerTarget(id: string, place?: Route["place"]): WindowTarget {
  return place === "trash" ? { kind: "reader", id, route: "#/trash" } : { kind: "reader", id };
}

/** An explicit switch side or focused message takes precedence over the current product. */
export function WindowKeys() {
  const windows = useOpenWindow();
  const frame = useContext(FrameContext)?.api;
  const current = useWindowHost()?.current;
  const target = (event?: KeyboardEvent): WindowTarget | HTMLButtonElement | null => {
    const element = event?.target instanceof Element ? event.target : null;
    const product = element?.closest<HTMLElement>("[data-window-product]")?.dataset.windowProduct;
    if (product === "mail" || product === "cal") return { kind: product };
    if (!frame || frame.route.stage !== null || frame.over !== null) return null;
    // A menu stands apart from its opener (context menus outside it, the letter's own menu inside another
    // column), so the key loses the target; run the printed row instead.
    const menu = element?.closest<HTMLElement>('[role="menu"]');
    if (menu && windows?.shortcut) {
      const row = Array.from(
        menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"][aria-keyshortcuts]'),
      ).find((item) => item.getAttribute("aria-keyshortcuts") === windows.shortcut);
      if (row) return row;
    }
    const message = element?.closest<HTMLElement>(
      "[data-message-id], [data-conv-id], [data-read-column], [data-stream-item]",
    );
    const id =
      message?.dataset.messageId ??
      message?.dataset.convId ??
      message?.dataset.readColumn ??
      message?.dataset.streamItem ??
      undefined;
    if (id && !element?.closest("input, textarea, [contenteditable]")) {
      if (current?.kind === "reader" && current.id === id) return null;
      return readerTarget(id, frame.route.place);
    }
    if (current?.kind === "reader" || current?.kind === "compose") return null;
    return { kind: frame.product };
  };
  useKeyBindings(
    windows
      ? [
          {
            chord: OPEN_WINDOW_CHORD,
            label: windows.label,
            group: "navigate",
            inInput: true,
            when: (event) => target(event) !== null,
            run: (event) => {
              // A held key sends repeats of the same press; one press opens one window.
              if (event.repeat) return;
              const next = target(event);
              // The menu row owns closing and opening; the press runs it as a click.
              if (next instanceof HTMLButtonElement) {
                next.click();
                return;
              }
              if (next) windows.open(next);
            },
          },
        ]
      : [],
    "global",
  );
  return null;
}
