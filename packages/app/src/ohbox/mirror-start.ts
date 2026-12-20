import type { IndexedDbMirrorStore } from "@ohmail/client-engine";
import {
  armStartupTiming,
  waitForList,
  idleAfterList,
  startEnabled,
  lastStartVeto,
  rememberStartVeto,
} from "@ohmail/app-logic/session";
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

export function mirrorStart(
  page: Window,
  store: IndexedDbMirrorStore,
  host: "web" | "phone",
  scope: string,
  hello: Promise<{ features?: { startVeto?: string[] } } | null> | null,
): void {
  const veto = hello ? lastStartVeto(page, scope) : [];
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
  if (hello)
    void hello
      .then((answer) => {
        if (!answer) return;
        rememberStartVeto(page, scope, answer.features?.startVeto);
      })
      .catch(() => {});
}
