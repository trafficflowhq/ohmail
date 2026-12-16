/** The filings that wait, over this window's bridge — `filings-wire.ts` holds the requests. */
import { bridgeFetch } from "./bridge-fetch.js";
import { filingsVia } from "./filings-wire.js";

import type { FilingCalls } from "@ohmail/app-logic/mailboxes/pane/calls";
import type { Answered } from "@ohmail/app-logic/mailboxes/connect/types";
import { refusalOf } from "@ohmail/app-logic/mailboxes/connect/refusal";

export const filingsOverBridge = filingsVia(bridgeFetch);

async function answer<T>(call: () => Promise<T>): Promise<Answered<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (failure) {
    return { ok: false, refusal: refusalOf(failure) };
  }
}

export const desktopFilings: FilingCalls = {
  read: (id) => answer(() => filingsOverBridge.read(id)),
  retry: (id, folder) => answer(async () => ({ skipped: 0, ...await filingsOverBridge.retry(id, folder) })),
  leave: (id, folder, through) => answer(async () => ({ remaining: 0, ...await filingsOverBridge.leave(id, folder, through) })),
};
