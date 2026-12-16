import "@ohmail/tokens/tokens.css";
import "@ohmail/tokens/faces.css";
import "@ohmail/tokens/mono.css";
import "@ohmail/tokens/design/fonts.css";
import { createRoot } from "react-dom/client";
import { MemoryMirrorStore, OhmailEngine, type EngineAdapter, type ListOlderFn } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { calendar } from "@ohmail/app/calendar";
import { paletteOver } from "@ohmail/app/palette";
import { Frame } from "@ohmail/app/frame";
import { MailGround, mailPlaces, mailReader } from "@ohmail/app/mail";
import { fragmentAddress } from "@ohmail/app/host/browser";
import { TextProvider, type Messages } from "@ohmail/app/text";
import { letterBody } from "@ohmail/app/reader/body";
import words from "../../messages/en.json";
import { letter } from "../../../../packages/app/test/reader/support/fake-mail.js";
import { writeMailboxChip } from "../../../../packages/app/src/ohbox/mailbox-chip.js";
import { fakeHost } from "../../../../packages/app/test/support/fake-host.js";
import { fakeWindow } from "../../../../packages/app/test/support/fake-window.js";

const options = new URLSearchParams(location.search);
const single = options.has("single");
const longSender = options.has("long-sender");
const date = new Date(Date.UTC(2026, 10, 20, 19)).toISOString();
const mailboxId = (n: number) => (single || n % 2 === 0 ? "primary" : "secondary");
const letters = [
  ...Array.from({ length: 85 }, (_, n) =>
    letter(`inbox-${n}`, {
      ...(longSender
        ? {
            from: {
              ...letter("sender").from,
              name: "The Correspondence Department of the International Association of Independent Workshop Studios",
            },
          }
        : {}),
      mailboxId: mailboxId(n),
      date: new Date(Date.UTC(2026, 10, 20, 19, -n)).toISOString(),
      subject:
        n < 2
          ? "The same delivery"
          : n < 7
            ? `Atlas sample ${n}`
            : n < 9
              ? "Daily dispatch"
              : `Workshop note ${n}`,
      threadId: n === 7 || n === 8 ? "daily" : null,
      labels: n === 2 || n === 3 ? ["workshop", "studio"] : [],
      unread: false,
    }),
  ),
  ...Array.from({ length: 24 }, (_, n) =>
    letter(`receipt-${n}`, {
      date: new Date(Date.UTC(2026, 10, 20, 19, -n)).toISOString(),
      mailboxId: mailboxId(n),
      subject: `Workshop receipt ${n}`,
      folder: "ohmail/Receipts",
      unread: false,
    }),
  ),
  letter("waiting", {
    mailboxId: "primary",
    folder: "ohmail/Screener",
    subject: "A new request",
    from: { name: "New correspondent", address: "new@example.test" },
  }),
];
const sender = letters[0]!.from.address;
const mirror = new MemoryMirrorStore();
await mirror.load();
let seq = 0;
await mirror.applyChanges([
  {
    type: "rule",
    op: "create",
    id: "workshop-sender",
    seq: ++seq,
    updatedAt: date,
    entity: {
      id: "workshop-sender",
      kind: "sender",
      match: sender,
      destination: "INBOX",
      priority: 0,
      enabled: true,
      provenance: "seeded-from-sent",
      stats: { hits: 0, lastHitAt: null, demotions: 0 },
      createdAt: date,
      updatedAt: date,
    },
  },
  ...letters.map((m) => ({
    type: "message" as const,
    op: "create" as const,
    seq: ++seq,
    id: m.id,
    entity: m,
    updatedAt: m.updatedAt,
  })),
  ...[
    ["workshop", "Workshop project"],
    ["studio", "Studio project"],
  ].map(([id, name]) => ({
    type: "tag" as const,
    op: "create" as const,
    seq: ++seq,
    id: id!,
    entity: { id, name, hue: "blue", createdAt: date, updatedAt: date },
    updatedAt: date,
  })),
]);
const archivedReceipt = letter("archive", {
  date: new Date(Date.UTC(2026, 10, 18)).toISOString(),
  subject: "Workshop receipt",
  folder: "ohmail/Receipts",
});
const adapter: EngineAdapter & { listMessages: ListOlderFn } = {
  listMessages: async (view, { startBelow }) => {
    const archive = [archivedReceipt];
    const items = archive.filter((m) => view === "receipts" && m.folder === "ohmail/Receipts" &&
      m.date && startBelow?.date && m.date < startBelow.date);
    return { items, nextCursor: null };
  },
  sync: async () => ({
    changes: { creates: [], updates: [], moves: [], deletes: [] },
    cursor: "0",
    hasMore: false,
    serverTime: date,
  }),
  mutate: async (mutation) => {
    if (mutation.kind !== "tag_assign") return { changes: [], seq };
    const m = mirror.get<EngineMessage>("message", mutation.messageId);
    if (!m) return { changes: [], seq };
    const labels = mutation.assigned
      ? [...new Set([...m.labels, mutation.tagId])]
      : m.labels.filter((id) => id !== mutation.tagId);
    return {
      changes: [
        {
          type: "message",
          op: "update",
          seq: ++seq,
          id: m.id,
          entity: { ...m, labels },
          updatedAt: m.updatedAt,
        },
      ],
      seq,
    };
  },
  fetchBody: async () => ({
    text: "A note from the workshop.",
    html: null,
    loadedRemoteContent: false,
    unsubscribe: "no_header",
    unsubscribeUrl: null,
  }),
  withdrawSend: async () => ({ outcome: "unsupported" }),
  searchServer: async (query) => {
    const items = [...mirror.list<EngineMessage>("message"), archivedReceipt]
      .filter((m) => m.subject.toLowerCase().includes(query.toLowerCase()));
    return { items, total: items.length, totalExact: true, ms: 1, tier: "exact" };
  },
};
const engine = new OhmailEngine({ adapter, store: mirror });
const viewport = fakeWindow(innerWidth < 700 ? "phone" : "desktop");
viewport.resize(innerWidth, innerHeight);
const roster = [
  { id: "primary", address: "primary@example.test", displayName: "Workshop Mail" },
  { id: "secondary", address: "secondary@example.test", displayName: "Studio Mail" },
]
  .slice(0, single ? 1 : 2)
  .map((mailbox) => ({
    ...mailbox,
    status: "connected",
    lastSyncAt: date,
    firstImportDoneAt: date,
    organizerRole: "organizer",
    organizerChecked: true,
    organizeConsentedAt: date,
    createdAt: date,
    organizedBy: null,
  }));
writeMailboxChip("acct-1", true);
const { host } = fakeHost({
  engine,
  service: "self",
  scope: "acct-1",
  window: viewport,
  above: MailGround,
  overs: { palette: paletteOver },
  places: mailPlaces(),
  reader: mailReader({ body: letterBody, look: "none" }),
  products: "both",
  mailboxes: async () => roster,
  calendar: { ...calendar, useSwitchOffered: () => true, useSwitchHome: () => undefined },
});
createRoot(document.getElementById("root")!).render(
  <TextProvider locale="en" messages={words as unknown as Messages} timeZone="UTC">
    <Frame
      host={{
        ...host,
        capabilities: { ...host.capabilities, searchBy: "people" },
        device: { ...host.device, address: fragmentAddress(window) },
      }}
    />
  </TextProvider>,
);
