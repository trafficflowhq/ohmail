import { mirrorStart } from "@ohmail/app/mail";
import type { KeptIdbStore } from "./kept-store";

/** Native has already admitted the route. A standalone page has no server capabilities. */
export function startPhoneViewport(
  page: Window,
  store: KeptIdbStore,
  scope: string,
  locale: string,
  mayShow: () => boolean,
  features: Promise<{ startVeto?: string[] } | undefined> | null,
) {
  return mirrorStart(
    page,
    store,
    "phone",
    scope,
    locale,
    mayShow,
    features?.then((value) => value ? { features: value } : null) ?? null,
  );
}
