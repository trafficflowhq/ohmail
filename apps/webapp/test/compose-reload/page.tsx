import "@ohmail/tokens/tokens.css";
import "@ohmail/tokens/design/fonts.css";
import { createRoot } from "react-dom/client";
import {
  IndexedDbMirrorStore,
  MutationRejectedError,
  OhmailEngine,
  type EngineAdapter,
  type SyncResponse,
} from "@ohmail/client-engine";
import { Frame } from "@ohmail/app/frame";
import { MailGround, mailPlaces, mailReader } from "@ohmail/app/mail";
import { fragmentAddress } from "@ohmail/app/host/browser";
import { TextProvider, type Messages } from "@ohmail/app/text";
import { letterBody } from "@ohmail/app/reader/body";
import { fakeHost } from "../../../../packages/app/test/support/fake-host.js";
import { fakeWindow } from "../../../../packages/app/test/support/fake-window.js";
import words from "../../messages/en.json";
import german from "../../messages/de.json";

declare const submit: (
  mutation: Parameters<EngineAdapter["mutate"]>[0],
  id: string,
) => ReturnType<EngineAdapter["mutate"]>;
const scope = "mail";
const date = new Date().toISOString();
const store = new IndexedDbMirrorStore({ owner: scope });
const creates = (window as unknown as { seed?: SyncResponse["changes"]["creates"] }).seed ?? [];
const elapsed = Number(sessionStorage.getItem("elapsed"));
// Let the first sync finish before the browser grants this window its outbox lock.
let grant!: () => void;
const afterStart = new Promise<void>((resolve) => {
  grant = resolve;
});
const engine = new OhmailEngine({
  ...(elapsed
    ? {
        locks: {
          query: () => navigator.locks.query(),
          async request(name, options, callback) {
            await afterStart;
            return navigator.locks.request(name, options, callback);
          },
        },
      }
    : {}),
  now: () => new Date(Date.now() + elapsed),
  store,
  adapter: {
    sync: async () => ({
      changes: { creates, updates: [], moves: [], deletes: [] },
      cursor: String(creates.length),
      hasMore: false,
      serverTime: date,
    }),
    fetchBody: async () => null,
    withdrawSend: async () => ({ outcome: "unsupported" }),
    mutate: async (mutation, opts) => {
      const result = await submit(mutation, opts.idempotencyKey);
      if (result && "refuse" in result && result.refuse === "draft_changed")
        throw new MutationRejectedError("This draft changed", {
          code: result.refuse,
          status: 409,
          retryable: false,
        });
      if (!result) throw new MutationRejectedError("Offline", { code: "network", retryable: true });
      return result;
    },
  },
});
const fetchMessage = engine.fetchMessage.bind(engine);
const lookups: string[] = [];
Object.assign(window, { lookups });
engine.fetchMessage = (id) => {
  lookups.push(id);
  return fetchMessage(id);
};
const viewport = fakeWindow(matchMedia("(pointer: coarse)").matches ? "phone" : "desktop");
viewport.resize(innerWidth, innerHeight);
const { host } = fakeHost({
  engine,
  scope,
  service:
    location.search === "?service=managed"
      ? "managed"
      : location.search === "?service=ownComputer"
        ? "ownComputer"
        : "self",
  window: viewport,
  above: MailGround,
  places: mailPlaces(),
  reader: mailReader({ body: letterBody, look: "none" }),
  mailboxes: async () =>
    ["primary", ...(sessionStorage.getItem("secondMailbox") ? ["studio"] : [])].map((id) => ({
      id,
      address: [id === "primary" ? "writer" : id, "example.invalid"].join("@"),
      displayName: id === "primary" ? "Workshop Mail" : "Studio Mail",
      status: "connected" as const,
      lastSyncAt: date,
      firstImportDoneAt: date,
      organizerRole: "organizer" as const,
      organizerChecked: true,
      organizeConsentedAt: date,
      createdAt: date,
      organizedBy: null,
    })),
});
// Hold collection while the mirror tells the shell the send left the queue.
const flush = engine.flushPending.bind(engine);
let collect!: () => void;
const ready = new Promise<void>((resolve) => {
  collect = resolve;
});
engine.flushPending = async () => {
  if (engine.hasLateResults()) await ready;
  return flush();
};
Object.assign(window, { collect });
const boot = engine.start().finally(grant);
// Force the retry to finish before the shell can observe its confirmation.
if (sessionStorage.getItem("bootBeforeFrame")) await boot;
Object.assign(window, { engine });
createRoot(document.getElementById("root")!).render(
  <TextProvider
    locale={location.search === "?german" ? "de" : "en"}
    messages={(location.search === "?german" ? german : words) as unknown as Messages}
    timeZone="UTC"
  >
    <Frame
      host={{
        ...host,
        device: {
          ...host.device,
          address: fragmentAddress(window),
          build: {
            ...host.device.build,
            surface: sessionStorage.getItem("desktop") || location.search === "?desktop" ? "desktop" : "web",
          },
        },
      }}
    />
  </TextProvider>,
);
