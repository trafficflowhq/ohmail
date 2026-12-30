/**
 * THE PHONE'S CLIENT ENGINE, composed in the page as the desktop's window composes its own: the
 * adapter over the bridge (native adds the server, the base and the bearer), inside the account rule,
 * over the page's copy partitioned by the scope native minted. The engine's own outbox replay is on;
 * the queue's rows are written natively before the copy publishes them (the keeper's store).
 */
import { HttpAdapter, OhmailEngine, SYNC_ENTITY_TYPES, type MirrorStore } from "./engine-package";
import { KeptIdbStore } from "./kept-store";
import { BROWSER_WINDOW } from "@ohmail/app-logic/session/store-windows";
import type { KeptRow, ShellConfig } from "../../src/shell/bridge-kinds";
import { accountGuarded } from "./account-guard";
import { note, type Bridge } from "./bridge";
import { accountFetch } from "./account-fetch";
import { bridgeFetch } from "./bridge-fetch";

export interface PhoneEngine {
  readonly engine: OhmailEngine;
  readonly store: MirrorStore;
}

/** Every row native keeps for the scope. It hands them over in portions, and one that fails fails the whole reading. */
async function keptRowsOf(bridge: Bridge, scope: string): Promise<KeptRow[]> {
  const rows: KeptRow[] = [];
  for (;;) {
    const last = rows.at(-1);
    const portion = await bridge.request("keptRows", { scope, ...(last ? { after: [last.type, last.id] as const } : {}) });
    rows.push(...portion.rows);
    if (!portion.more) return rows;
    if (portion.rows.length === 0) throw new Error("the native keeper named more rows and gave none");
  }
}

/** The page's copy of one scope, its queue kept natively first. */
export function keptStoreOf(bridge: Bridge, scope: string, calendarOnly = false): KeptIdbStore {
  return new KeptIdbStore({ owner: scope, calendarOnly }, {
    rows: () => keptRowsOf(bridge, scope),
    write: async (puts, deletes) => (await bridge.request("keepRows", { scope, puts, deletes })).kept,
  });
}

/** The page's requests of one scope, all of them over the bridge. */
export function phoneAdapter(config: Pick<ShellConfig, "app" | "scope" | "setting">, bridge: Bridge): HttpAdapter {
  const paired = config.setting !== "standalone";
  const calendarOnly = config.app === "ohcal";
  return new HttpAdapter({
    // Root-relative: native composes the server and the base. No cookie is ever read on the page.
    baseUrl: "",
    fetch: bridgeFetch(bridge, config.scope),
    getCookie: () => null,
    // A letter to the Cloud with large files sends them ahead of it, one by one; native carries them (`staged-uploads.ts`).
    stageAttachments: config.setting === "managed" && !calendarOnly,
    // The two `/hello` reads a paired server answers; the phone's own engine is this same build.
    forwardPartsCheck: paired && !calendarOnly,
    scheduleFilesCheck: paired && !calendarOnly,
    calendarOnly,
    ...(calendarOnly ? {
      saveCalendarSettings: (body) => accountFetch(bridge, config.scope)("/calendar/settings", "PATCH", body),
    } : {}),
  });
}

/** `store` is the page's copy: the keeper's store in the shell, a plain one in a test that needs none. */
export function createPhoneEngine(
  config: ShellConfig,
  bridge: Bridge,
  store: MirrorStore = keptStoreOf(bridge, config.scope, config.app === "ohcal"),
): PhoneEngine {
  const calendarOnly = config.app === "ohcal";
  const engine = new OhmailEngine({
    adapter: accountGuarded(phoneAdapter(config, bridge), config.accountId),
    store,
    // The phone's bound on its copy: 90 days, 5,000 to 10,000 rows, as on the web and the desktop.
    storePolicy: BROWSER_WINDOW,
    types: [...SYNC_ENTITY_TYPES],
    calendarOnly,
    uuid: () => crypto.randomUUID(),
    inlineImageUrls: "object",
    // One page per scope: every kept row is this engine's. With the web view's own locks on, a row
    // only the keeper holds (the view's storage emptied) would name a dead owner and never be sent.
    locks: null,
    // An upload that is under way when the phone is put away finishes in the time the system gives.
    onFilesWorking: (working) => note(bridge, "fileWork", working ? 1 : 0),
  });
  return { engine, store };
}
