import type { IndexedDbMirrorStore } from "@ohmail/client-engine";
import { readStoredVerdict } from "@ohmail/app-logic/doors/wall-lift";
import {
  armStartupTiming,
  waitForList,
  idleAfterList,
  startEnabled,
  lastStartVeto,
  onStartVeto,
  rememberStartVeto,
} from "@ohmail/app-logic/session";
import { routeOf } from "../frame/route.js";
import { acceptsSavedOhbox, refreshSavedDates, type OhboxStartup, type SavedOhbox } from "./SavedOhbox.js";

export function listDestination(fragment: string): boolean {
  const route = routeOf(fragment);
  return route.place === "ohbox" && route.open === null && route.stage === null;
}

async function beforePrefetch(page: Window, first: boolean): Promise<void> {
  if (first) await waitForList();
  if (!first && !page.document.hidden) return;
  do {
    if (page.document.hidden)
      await new Promise<void>((resolve) => {
        page.document.addEventListener("visibilitychange", () => resolve(), { once: true });
      });
    await new Promise<void>((resolve) => {
      if (typeof requestIdleCallback === "function") requestIdleCallback(() => resolve(), { timeout: 2000 });
      else setTimeout(resolve, 0);
    });
  } while (page.document.hidden);
}

export interface MirrorLaunch {
  current(): OhboxStartup | null;
  subscribe(listener: () => void): () => void;
  stop(): void;
}

/** The two reads share one database open. Only the small read publishes held rows. */
export function mirrorStart(
  page: Window,
  store: IndexedDbMirrorStore,
  host: "web" | "phone",
  scope: string,
  locale: string,
  mayShow: () => boolean,
  hello: Promise<{ needsSetup?: boolean; features?: { startVeto?: string[] } } | null> | null,
): MirrorLaunch | null {
  const veto = hello ? lastStartVeto(page, scope) : [];
  const armed = startEnabled(page, "savedList", host);
  if (armed) store.armStartView();
  armStartupTiming();
  if (startEnabled(page, "bodiesAfterList", host, veto)) {
    store.deferBodies(idleAfterList());
    store.visibleBodies = () =>
      Array.from(
        page.document.querySelectorAll<HTMLElement>(".ob-list > .ob-scroll .oh-row[data-id]"),
        (node) => node.dataset.id!,
      );
    store.beforePrefetch = (first) => beforePrefetch(page, first);
  }
  const stamp = { scope, locale };
  const closed = () => host === "web" && readStoredVerdict(scope) === "closed";
  let stopped = false;
  let denied = false;
  let current: OhboxStartup | null = null;
  const listeners = new Set<() => void>();
  function publish(value: OhboxStartup | null) {
    current = value;
    for (const listen of listeners) listen();
  }
  const deny = () => {
    if (!armed || denied || stopped) return;
    denied = true;
    if (current) {
      current.launch.pressed = null;
      current.launch.saved = null;
      publish(null);
    }
    void store.writeStartView(stamp, null);
  };
  const apply = (names: string[]) => {
    if (names.includes("savedList")) deny();
  };
  const off = hello && armed ? onStartVeto(page, scope, apply) : undefined;
  if (hello)
    void hello
      .then((answer) => {
        if (!answer || stopped) return;
        rememberStartVeto(page, scope, answer.features?.startVeto);
        if (answer.needsSetup) deny();
      })
      .catch(() => {});
  if (!armed) return null;
  store.allowStartSave = () => !stopped && !denied && !closed();
  const start: OhboxStartup = {
    mirror: true,
    details: new Map(),
    launch: { saved: null, pressed: null },
    save(value, leave) {
      if (stopped || denied) return;
      if (closed()) {
        deny();
        return;
      }
      if (!value) void store.writeStartView(stamp, null);
      else if (acceptsSavedOhbox(value)) {
        const { savedAt: _, ...rows } = value;
        void store.writeStartView(stamp, rows, leave);
      }
    },
    onLeave(save) {
      const hidden = () => {
        if (page.document.hidden) save();
      };
      page.document.addEventListener("visibilitychange", hidden);
      page.addEventListener("pagehide", save);
      return () => {
        page.document.removeEventListener("visibilitychange", hidden);
        page.removeEventListener("pagehide", save);
      };
    },
  };
  if (veto.includes("savedList") || closed()) deny();
  else if (!mayShow()) publish(start);
  else
    void store.readStartView<SavedOhbox>(stamp, acceptsSavedOhbox).then((view) => {
      if (stopped || denied) return;
      if (closed()) {
        deny();
        return;
      }
      if (view && mayShow()) start.launch.saved = refreshSavedDates(view, new Date());
      publish(start);
    });
  return {
    current: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop() {
      stopped = true;
      off?.();
      listeners.clear();
    },
  };
}
