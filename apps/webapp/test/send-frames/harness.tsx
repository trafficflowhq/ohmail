/**
 * THE SEND FRAMES HARNESS: the real shell over a memory mirror and a scriptable server, in a real browser with the
 * app's stylesheets, so writing and sending render as a person sees them: the docked reply, the new letter, the
 * send in the thread with its Undo, a send that fails, the stream's pill. `?lang=de` and `?scheme=dark` pick the
 * words and the scheme; `window.__sf` is the rig. Nothing here reaches a network.
 */
import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { createElement as h } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import {
  MemoryMirrorStore,
  MutationRejectedError,
  OhmailEngine,
  mutationEffects,
  type SyncChange,
} from "@ohmail/client-engine";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import { portalRenderer } from "@ohmail/ui/portal-renderer";
import { threadOrderKey } from "@ohmail/app-logic/storage/persisted-ui";
import { AppShell, HARNESS_SCOPE } from "../_todays-shell.js";
import { WEB_PANE_PARTS } from "../../app/(product)/mailbox/pane-parts";
import en from "../../messages/en.json";
import de from "../../messages/de.json";
import "../../app/app.css";
import "../../app/zero-layout.css";

const NOW = new Date("2026-12-02T09:24:00.000Z");
const ME = "mila@lichtgrat.example";
let seq = 0;

const q = new URLSearchParams(location.search);
if (q.get("order") === "top") localStorage.setItem(threadOrderKey(HARNESS_SCOPE), "top");
const lang = q.get("lang") === "de" ? "de" : "en";
const scheme = q.get("scheme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = scheme;
document.documentElement.lang = lang;

const person = (name: string, address: string) => ({ name, address });
const GIULIA = person("Giulia Ferrari", "giulia@terraglaze.example");
const MILA = person("Mila Arnold", ME);

const msg = (id: string, o: Partial<EngineMessage> = {}): EngineMessage =>
  ({
    id,
    accountId: "a1",
    mailboxId: "mb1",
    threadId: `t-${id}`,
    messageIdHeader: `<${id}@mail.example>`,
    folder: "INBOX",
    subject: `A letter about ${id}`,
    from: GIULIA,
    to: [MILA],
    cc: [],
    date: "2026-12-02T08:29:00.000Z",
    unread: false,
    labels: [],
    snippet: "",
    hasAttachments: false,
    attachmentCount: 0,
    updatedAt: "2026-12-02T08:29:00.000Z",
    ...o,
  }) as unknown as EngineMessage;

const GLAZE = "Glaze delivery for the December evening";
const BODIES: Record<string, string> = {
  g1: "Buongiorno Mila\n\nThe three kilos of sage green are packed and the matte white follows next week. We can deliver Thursday before noon or Friday after two, whichever suits the atelier better.\n\nThe invoice goes out with the second parcel, as last time.\n\nA presto,\nGiulia",
  g2: "Thank you, Giulia. I am checking with Ben who is at the atelier on Thursday and will confirm today.\n\nMila",
  g3: "Perfect. One more thing: the sage green was mixed a little thicker this time, so it may need two or three percent of water before it goes on. A test tile will tell you.\n\nDo you still want the two flat brushes for the wax resist? I have them here.\n\nGiulia",
};
const news = (id: string, from: string, subject: string, day: number, text: string): EngineMessage => {
  BODIES[id] = text;
  return msg(id, {
    folder: "ohmail/News",
    from: person(from, `hello@${id}.example`),
    subject,
    snippet: text.slice(0, 120),
    date: new Date(Date.UTC(2026, 11, day, 7, 10 + day)).toISOString(),
  });
};
const receipt = (id: string, from: string, subject: string, day: number, text: string): EngineMessage => {
  BODIES[id] = text;
  return msg(id, {
    folder: "ohmail/Receipts",
    from: person(from, `billing@${id}.example`),
    subject,
    snippet: text.slice(0, 120),
    date: new Date(Date.UTC(2026, 10, 20 + day, 10, day)).toISOString(),
  });
};
const LOREM =
  "This week we look at slow firing and what it does to a celadon. Three studios sent their curves and we print them side by side, with the tiles they came with.\n\nAlso inside: a visit to the clay pit near Einsiedeln, the autumn reading list, and the dates of the spring market.\n\nAs always, reply to this mail if you want your own kiln log in the next issue.";

const rows: EngineMessage[] = [
  msg("g1", { threadId: "t-glaze", subject: GLAZE, date: "2026-12-01T09:12:00.000Z", snippet: BODIES.g1 }),
  msg("g2", {
    threadId: "t-glaze",
    subject: `Re: ${GLAZE}`,
    from: MILA,
    to: [GIULIA],
    folder: "Sent" as EngineMessage["folder"],
    date: "2026-12-01T10:40:00.000Z",
    snippet: BODIES.g2,
  }),
  msg("g3", { threadId: "t-glaze", subject: `Re: ${GLAZE}`, date: "2026-12-02T08:29:00.000Z", snippet: BODIES.g3 }),
  msg("s1", {
    from: person("Ben Arnold", "ben@lichtgrat.example"),
    subject: "Kiln element held through four firings",
    date: "2026-12-01T16:02:00.000Z",
    snippet: "Short note from the atelier.",
  }),
  news("n1", "Makers Dozen", "Twelve studios, one glaze", 1, LOREM),
  news("n2", "Tonwerk Journal", "Slow firing, measured", 2, LOREM),
  news("n3", "Kiln Letter", "What a celadon wants", 3, LOREM),
  news("n4", "Erdton Atelier", "The spring market dates", 4, LOREM),
  news("n5", "Roestsonntag", "Sunday roast, issue 48", 5, LOREM),
  receipt(
    "r1",
    "Terraglaze",
    "Invoice 2026-118",
    1,
    "Invoice 2026-118\n\nSage green, 3 kg\nMatte white, 1 kg\n\nTotal CHF 184.50",
  ),
  receipt("r2", "Postverlag", "Your order has shipped", 2, "Order 77120 left the warehouse today.\n\nTotal CHF 42.00"),
  receipt("r3", "Stadtwerk", "Electricity, November", 3, "Your November statement is ready.\n\nTotal CHF 96.20"),
];
if (q.has("short")) {
  BODIES.g1 = BODIES.g1!.repeat(4);
  BODIES.g3 = "The brushes are ready.";
}
if (q.has("inbox")) {
  for (let index = 0; index < 34; index++) {
    const id = `letter-${index}`;
    BODIES[id] = "The kiln is ready.";
    rows.push(msg(id, { date: new Date(Date.UTC(2026, 10, 1, 10, index)).toISOString() }));
  }
}
if (q.has("single")) {
  rows.splice(0, 2);
  BODIES.g3 = BODIES.g3!.repeat(4);
}
if (q.has("long")) {
  /* A conversation of forty letters (`?long=<n>`: n more than its three): the newest stays g3, the others came before
     it through November. */
  const more = Number(q.get("long")) || 37;
  for (let index = 0; index < more; index++) {
    const id = `gl${index}`;
    const mine = index % 2 === 1;
    BODIES[id] = `Letter ${index + 1} about the glaze order.\n\n${LOREM}`;
    rows.push(
      msg(id, {
        threadId: "t-glaze",
        subject: `Re: ${GLAZE}`,
        ...(mine ? { from: MILA, to: [GIULIA], folder: "Sent" as EngineMessage["folder"] } : {}),
        date: new Date(Date.UTC(2026, 10, 1 + Math.floor(index * 0.8), 9, index)).toISOString(),
        snippet: BODIES[id]!.slice(0, 120),
      }),
    );
  }
}
if (q.has("group")) {
  const latest = rows.findIndex((message) => message.id === "g3");
  rows[latest] = { ...rows[latest]!, cc: [rows.find((message) => message.id === "s1")!.from] };
}
BODIES.s1 = "The new element has held through four firings now. Nothing to do on your side.\n\nBen";

type Outcome = "sent" | "failed" | "offline" | "held";
interface Rig {
  ready: boolean;
  draftSaved: boolean;
  draftFiles: () => string[][];
  receiveReply: () => Promise<void>;
  /** How the next send ends at the server. */
  outcome: Outcome;
  /** Sends the server took, by key. */
  delivered: string[];
  recipient: string;
  fileSent: () => Promise<void>;
  /** Hold the drafter's answer, so "Drafting" stands. */
  draftHangs: boolean;
  go: (hash: string) => void;
}
declare global {
  interface Window {
    __sf: Rig;
  }
}
const rig: Rig = {
  ready: false,
  draftSaved: false,
  draftFiles: () => store.list<{ attachmentNames?: string[] }>("draft").map(row => row.attachmentNames ?? []),
  receiveReply: async () => {
    BODIES.arrival = "The brushes are packed.";
    incoming.push(
      create(
        msg("arrival", {
          threadId: "t-glaze",
          subject: GLAZE,
          date: new Date(Date.UTC(2026, 11, 3)).toISOString(),
          snippet: BODIES.arrival,
        }),
      ),
    );
    await engine.syncOnce();
  },
  outcome: (q.get("out") as Outcome | null) ?? "sent",
  delivered: [],
  recipient: GIULIA.address,
  fileSent: async () => {
    if (!filed) throw new Error("No delivery to file");
    incoming.push(create(filed));
    await engine.syncOnce();
  },
  draftHangs: true,
  go: (hash) => {
    location.hash = hash;
  },
};
window.__sf = rig;

const create = (e: unknown, type = "message"): SyncChange =>
  ({
    type,
    op: "create",
    id: (e as { id: string }).id,
    seq: ++seq,
    updatedAt: NOW.toISOString(),
    entity: e,
  }) as SyncChange;

let filed: EngineMessage | null = null;
let filedHtml: string | null = null;
const incoming: SyncChange[] = [];
const store = new MemoryMirrorStore();
const engine = new OhmailEngine({
  store,
  now: () => new Date(),
  adapter: {
    sync: async () => ({
      changes: { creates: incoming.splice(0), updates: [], moves: [], deletes: [] },
      cursor: store.getCursor(),
      hasMore: false,
      serverTime: new Date().toISOString(),
    }),
    withdrawSend: async () => ({ outcome: "withdrawn" as const }),
    mutate: async (m: EngineMutation, o: { idempotencyKey: string }) => {
      if (m.kind === "mail_send") {
        if (rig.outcome === "offline")
          throw new MutationRejectedError("network failure: TypeError: Failed to fetch", {
            code: "network",
            retryable: true,
          });
        await new Promise((r) => setTimeout(r, 900));
        if (rig.outcome === "failed")
          throw new MutationRejectedError("smtp timeout", { status: 502, code: "send_failed", retryable: false });
        if (rig.outcome === "held")
          throw new MutationRejectedError("not confirmed", {
            status: 409,
            code: "send_unverified",
            retryable: false,
          });
        rig.delivered.push(o.idempotencyKey);
        const header = `sent-${o.idempotencyKey}@mail.example`;
        if (m.inReplyTo || m.forwardOf) {
          /* A reply or a forward is filed in the conversation it answers, as the server threads it. */
          const parent = rows.find((row) => row.id === (m.inReplyTo ?? m.forwardOf));
          filed = msg(m.forwardOf ? "filed-forward" : "filed-reply", {
            threadId: parent?.threadId ?? "t-glaze",
            subject: m.subject ?? (m.forwardOf ? `Fwd: ${parent?.subject ?? ""}` : `Re: ${GLAZE}`),
            from: MILA,
            to: m.to ?? (parent ? [parent.from] : []),
            folder: "Sent" as EngineMessage["folder"],
            messageIdHeader: header,
            date: new Date().toISOString(),
            snippet: m.body,
          });
          /* The server quotes the forwarded letter under the words written over it. */
          BODIES[filed.id] = m.forwardOf
            ? `${m.body}\n\n---------- Forwarded message ----------\n${BODIES[m.forwardOf] ?? ""}`
            : m.body;
          filedHtml = m.forwardOf ? null : (m.html ?? null);
        } else {
          filed = msg("filed-letter", {
            subject: m.subject ?? "",
            from: MILA,
            to: m.to ?? [],
            folder: "Sent" as EngineMessage["folder"],
            messageIdHeader: header,
            date: new Date().toISOString(),
            snippet: m.body,
          });
          BODIES[filed.id] = m.body;
          filedHtml = m.html ?? null;
        }
        return { changes: [], seq: null, providerMessageId: `<sent-${o.idempotencyKey}@mail.example>` };
      }
      const changes = mutationEffects(store, m, { now: () => new Date(), uuid: () => `id-${++seq}` }).map((e) => ({
        type: e.type,
        op: e.entity === null ? "delete" : e.move ? "move" : "update",
        id: e.id,
        seq: ++seq,
        updatedAt: new Date().toISOString(),
        entity: e.entity,
        ...(e.move ? { move: e.move } : {}),
      })) as SyncChange[];
      await store.applyChanges(changes);
      if (m.kind === "draft_save") rig.draftSaved = true;
      return {
        changes, seq: changes[changes.length - 1]?.seq ?? null,
        ...(m.kind === "draft_save" && m.draftId === null ? { entityId: changes[0]?.id } : {}),
      };
    },
    fetchBody: async (id: string) => {
      if (q.get("body") === "slow" && id === "g3") await new Promise((r) => setTimeout(r, 60_000));
      /* `?filedBody=<ms>`: the filed copy's text comes over a network, as a server's does. */
      if (id === filed?.id && q.has("filedBody")) await new Promise((r) => setTimeout(r, Number(q.get("filedBody"))));
      return {
        text: BODIES[id] ?? "",
        html: id === filed?.id ? filedHtml : null,
        loadedRemoteContent: false,
        unsubscribe: "no_header",
        unsubscribeUrl: null,
      };
    },
    listMessages: async () => ({ items: [], nextCursor: null }),
    timeline: async () => ({ total: rows.length, months: [], undated: 0 }),
    listAttachments: async () => [],
    listTrash: async () => ({ items: [], nextCursor: null }),
  },
} as never);

const SIGNATURE = "Mila Arnold\nLichtgrat Atelier · Tössfeldstrasse 14 · Winterthur";
/* `?account=top`: the conversation order is the account's own preference; the device keeps none. */
const accountOrder = q.get("account");
const preferenceEntries: Record<string, { value: unknown; stamp: number }> =
  accountOrder === "top" || accountOrder === "bottom" ? { threadOrder: { value: accountOrder, stamp: 2 } } : {};
const consentTransport = {
  foldersStorable: true,
  ...(accountOrder
    ? {
        changePreference: async (operation: { member: string; value?: unknown }) => {
          const entry = { value: operation.value, stamp: Date.now() };
          preferenceEntries[operation.member] = entry;
          return entry;
        },
      }
    : {}),
  state: async () => ({
    ...(accountOrder ? { uiPreferences: { version: 1, entries: preferenceEntries } } : {}),
    seedConfirmedAt: "2026-09-01T00:00:00.000Z",
    screeningResetAt: null,
    dormancyDays: 90,
    foldersEnabledAt: null,
    signatures: { mb1: SIGNATURE },
  }),
  setAutoSuggest: async () => ({ autoSuggestAt: null }),
  setDormancyDays: async () => ({}),
  setBlockRemoteImages: async () => ({ blockRemoteImagesAt: null }),
  setBlockTrackingPixels: async () => ({ loadTrackingPixelsAt: null }),
  setBlockAutoUnsubscribe: async () => ({ blockAutoUnsubscribeAt: null }),
  setFoldersEnabled: async () => ({ foldersEnabledAt: null }),
  setMailboxFoldersEnabled: async () => ({ folderMailboxesOff: {} }),
  setMailboxSignature: async () => ({ signatures: { mb1: SIGNATURE } }),
};
const roster = async () => [
  {
    id: "mb1",
    address: ME,
    status: "connected",
    errorCode: null,
    disabledReason: null,
    syncBlockedReason: null,
    syncBlockedSince: null,
    lastSyncAt: "2026-12-02T09:20:00.000Z",
    createdAt: "2026-09-01T00:00:00.000Z",
    organizerRole: "organizer" as const,
    organizedBy: null,
    organizeConsentedAt: "2026-09-01T00:00:00.000Z",
  },
];
/** A drafter that takes the press and, while `draftHangs`, never answers: the control says it is drafting. */
const draftReplyWire = {
  configured: () => true,
  create: () =>
    new Promise<never>((_, refuse) => {
      if (!rig.draftHangs) refuse(new Error("the harness drafts nothing"));
    }),
  read: async () => {
    throw new Error("the harness holds no draft");
  },
  fromText: () =>
    new Promise<never>((_, refuse) => {
      if (!rig.draftHangs) refuse(new Error("the harness drafts nothing"));
    }),
};

async function boot(): Promise<void> {
  await store.load();
  await store.applyChanges([
    /* `?nomailbox`: as a Cloud tab's mirror, which carries no mailbox rows; the roster names the address. */
    ...(q.has("nomailbox") ? [] : [create({ id: "mb1", address: ME, name: "Mila Arnold" }, "mailbox")]),
    // The people who write here are known: their mail stands in the Ohbox, not at the Screener.
    ...[GIULIA.address, "ben@lichtgrat.example"].map((match, i) =>
      create(
        {
          id: `rule-${i}`,
          kind: "sender",
          match,
          destination: "INBOX",
          enabled: true,
          createdAt: "2026-09-01T00:00:00.000Z",
        },
        "rule",
      ),
    ),
    ...rows.map((m) => create(m)),
  ]);
  const messages = lang === "de" ? de : en;
  createRoot(document.getElementById("app")!).render(
    h(NextIntlClientProvider, {
      locale: lang,
      messages,
      timeZone: "Europe/Zurich",
      now: NOW,
      children: h(ThemeProvider, {
        // Menus stand in the window's own layer, as the product's root hands it.
        children: h(portalRenderer.Provider, { value: createPortal }, h(ToastHost, {
          children: h(AppShell as never, {
            demo: false,
            ...(q.has("settings") ? { accountDoors: WEB_PANE_PARTS.account, general: WEB_PANE_PARTS.general } : {}),
            engine,
            consentTransport,
            mailboxFacts: roster,
            draftReplyWire,
            awayTransport: {
              state: async () => ({
                enabled: false, body: null, startsAt: null, endsAt: null,
                audience: "screened_in", throttle: "per_day", piles: ["INBOX"], updatedAt: null,
              }),
              save: async () => { throw new Error("The layout fixture does not send changes."); },
            },
          } as never),
        })),
      }),
    } as never),
  );
  rig.ready = true;
}
void boot();
