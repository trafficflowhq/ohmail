import { lastStartVeto, onStartVeto, startScope } from "@ohmail/app-logic/session";
import { startupMarks } from "@ohmail/app-logic/session/ui-vitals";
import { buildId } from "./build-id";

const shellCache = false;
const override = "ohmail.switch.shellCache";

// A live answer also applies when this tab cannot write local storage.
let liveVeto: { scope: string; names: string[] } | undefined;

function vetoed(): boolean {
  const scope = startScope();
  if (!scope) return false;
  const names = liveVeto?.scope === scope ? liveVeto.names : lastStartVeto(window, scope);
  return names.includes("shellCache");
}

function enabled(): boolean {
  if (vetoed()) return false;
  try {
    const choice = localStorage.getItem(override);
    if (choice === "on" || choice === "off") return choice === "on";
  } catch {
    // Storage may be disabled.
  }
  return shellCache;
}

// Both scripts share a registration and its push subscription.
export function workerScript(): string {
  return enabled() ? "/sw.js?assets" : "/sw.js";
}

function assetWorker(worker: ServiceWorker | null | undefined): boolean {
  return worker?.scriptURL?.endsWith("?assets") === true;
}

// The replacement can take control before the retiring worker handles purge.
async function removeAssets() {
  try {
    for (const name of await window.caches.keys()) {
      if (enabled()) return;
      if (name.startsWith("ohmail-assets-")) await window.caches.delete(name);
    }
  } catch {
    // Cache storage may be unavailable. Keep the push registration working.
  }
}

/** Notification sync can replace the registration before the mailbox mounts. */
export async function registerNotificationWorker(workers: ServiceWorkerContainer) {
  if (!enabled()) {
    if (assetWorker(workers.controller)) void removeAssets();
    else if (!workers.controller) {
      try {
        const reg = await workers.getRegistration?.();
        if (reg && [reg.active, reg.waiting, reg.installing].some(assetWorker) && !enabled()) void removeAssets();
      } catch {
        // Registration itself can still succeed.
      }
    }
  }
  return workers.register(workerScript());
}

/** Only the web mailbox mounts this. Registration never asks for notifications. */
export function mountShellCache(): () => void {
  const workers = navigator.serviceWorker;
  if (!workers || typeof workers.addEventListener !== "function") return () => {};
  let closed = false;
  let purged: ServiceWorker | undefined;
  let reclaiming: ServiceWorker | undefined;
  let usable = startupMarks().listUsable !== null;
  let requested: string | undefined;
  let cancel: (() => void) | undefined;

  function identify(worker: ServiceWorker | null) {
    try {
      if (!worker) return;
      if (enabled()) {
        purged = undefined;
        if (!workers.controller && assetWorker(worker)) {
          reclaiming = worker;
          worker.postMessage({ build: buildId(), claim: true });
        } else {
          worker.postMessage({ build: buildId() });
        }
      } else if (assetWorker(worker)) {
        register();
        if (purged !== worker) {
          purged = worker;
          void removeAssets();
          worker.postMessage("purge");
        }
      }
    } catch {
      // A redundant worker is replaced via controllerchange.
    }
  }

  function register() {
    cancel = undefined;
    const script = workerScript();
    if (closed || requested === script) return;
    requested = script;
    void workers.register(script)
      .then((result) => {
        if (!closed) identify(result.active);
      })
      .catch(() => {
        if (requested === script) requested = undefined;
      });
  }

  function refresh() {
    identify(workers.controller);
    // Scripts loaded before control returned missed the worker's fetch handler.
    if (reclaiming && workers.controller) {
      const claimed = reclaiming === workers.controller;
      reclaiming = undefined;
      if (claimed && enabled()) {
        for (const script of document.scripts) {
          if (script.src.startsWith(location.origin + "/_next/static/") && !script.src.includes("?")) {
            void fetch(script.src, { cache: "force-cache" }).catch(() => {});
          }
        }
      }
    }
    // An uncontrolled navigation can still have a previous asset registration.
    if (!workers.controller && vetoed() && requested !== "/sw.js") {
      void workers.getRegistration?.().then((reg) => {
        if (!closed && reg && vetoed()) {
          identify([reg.active, reg.waiting, reg.installing].find(assetWorker) ?? null);
        }
      }).catch(() => {});
    }
    cancel?.();
    cancel = undefined;
    if (!enabled() || !usable || requested === workerScript()) return;
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(register);
      cancel = () => window.cancelIdleCallback?.(handle);
    } else {
      const timer = setTimeout(register, 0);
      cancel = () => clearTimeout(timer);
    }
  }

  function ready() {
    if (usable) return;
    usable = true;
    refresh();
  }

  function changed(event: StorageEvent) {
    if (event.key === override || event.key === null) refresh();
  }

  function answer(event: MessageEvent) {
    if (event.data === "assetBuild") event.ports[0]?.postMessage(enabled() ? buildId() : null);
  }

  const unsubscribe = onStartVeto(window, startScope, (names, scope) => {
    liveVeto = { scope, names };
    refresh();
  });
  workers.addEventListener("controllerchange", refresh);
  workers.addEventListener("message", answer);
  window.addEventListener("storage", changed);
  window.addEventListener("pageshow", refresh);
  window.addEventListener("ohmailListUsable", ready);
  refresh();
  return () => {
    closed = true;
    unsubscribe();
    liveVeto = undefined;
    cancel?.();
    workers.removeEventListener("controllerchange", refresh);
    workers.removeEventListener("message", answer);
    window.removeEventListener("storage", changed);
    window.removeEventListener("pageshow", refresh);
    window.removeEventListener("ohmailListUsable", ready);
  };
}
