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
import { mailSettings, NO_PANE_PARTS, MailGround, mailPlaces, mailReader } from "@ohmail/app/mail";
import { fragmentAddress } from "@ohmail/app/host/browser";
import { TextProvider, type Messages } from "@ohmail/app/text";
import { letterBody } from "@ohmail/app/reader/body";
import words from "../../messages/en.json";
import { letter } from "../../../../packages/app/test/reader/support/fake-mail.js";
import { writeMailboxChip } from "../../../../packages/app/src/ohbox/mailbox-chip.js";
import { fakeHost } from "../../../../packages/app/test/support/fake-host.js";
import { fakeWindow } from "../../../../packages/app/test/support/fake-window.js";
import { busyCalendar, worldOf } from "../../../../packages/app/test/states/calrest-world.js";
import { GeneralPane } from "../../../../packages/app/src/settings/general/GeneralPane.js";
import { generalState } from "../../../../packages/app/src/settings/general/states.js";
import calendarWords from "../../../../packages/app/messages/calendar.en.json";

const options = new URLSearchParams(location.search);
const budget = options.has("budget");
const single = budget || options.has("single");
const longSender = options.has("long-sender");
const date = new Date(Date.UTC(2026, 10, 20, 19)).toISOString();
const mailboxId = (n: number) => (single || n % 2 === 0 ? "primary" : "secondary");
const letters = [
  ...Array.from({ length: budget ? 4975 : 85 }, (_, n) =>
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
      unread: budget && n === 4,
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
const requests: string[] = [];
let loads = 0;
let seeds = 0;
class TestMirror extends MemoryMirrorStore {
  override async load() {
    loads++;
    await super.load();
  }
  override async applyChanges(changes: Parameters<MemoryMirrorStore["applyChanges"]>[0]) {
    if (changes.length >= 5000) seeds++;
    await super.applyChanges(changes);
  }
}
const mirror = budget ? new TestMirror() : new MemoryMirrorStore();
await mirror.load();
let seq = 0;
const records = budget ? busyCalendar() : null;
const calendarEnabledAt = new Date(Date.UTC(2026, 10, 10, 8)).toISOString();
await mirror.applyChanges([
  ...(budget ? [{ type: "settings", op: "create" as const, id: "acct-1", seq: ++seq,
    entity: { accountId: "acct-1", calendarEnabledAt }, updatedAt: date }] : []),
  ...(records ? (["calendar_connection", "calendar", "calendar_event"] as const).flatMap(type =>
    records[type].map(entity => ({ type, op: "create" as const, seq: ++seq, id: entity.id, entity, updatedAt: date })),
  ) : []),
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
if (budget) await mirror.setMeta("calendarReadFor", calendarEnabledAt);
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
    if (budget && (mutation.kind === "move" || mutation.kind === "mark_seen" || mutation.kind === "screener_decide")) {
      if (mutation.kind === "screener_decide" && (mutation.decision !== "yes" || mutation.dest !== "ohbox"))
        throw new Error("Expected a decision for Ohbox");
      requests.push(mutation.kind);
      const ids = mutation.kind === "mark_seen" ? mutation.messageIds
        : [mutation.kind === "move" ? mutation.messageId : mutation.senderId];
      const changes = ids.map(id => {
        const message = mirror.get<EngineMessage>("message", id)!;
        const patch = mutation.kind === "mark_seen" ? { unread: mutation.unread }
          : mutation.kind === "move" ? { folder: mutation.folder }
          : { folder: "INBOX", unread: !mutation.read };
        return { type: "message" as const, op: "update" as const, seq: ++seq, id,
          entity: { ...message, ...patch }, updatedAt: date };
      });
      return { changes, seq };
    }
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
  fetchBody: async (id) => ({
    text: budget ? `The text of ${id}.` : "A note from the workshop.",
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
type Visit = ReturnType<typeof busyCalendar>["calendar_event"][number];
const events = () => mirror.list<Visit>("calendar_event");
function readBudget() {
  const at = Date.UTC(2026, 10, 10, 11);
  return {
    ready: {
      letters: mirror.list("message").length, events: events().length, accounts: roster.length,
      calendars: mirror.list("calendar").length,
      overlaps: events().filter(e => Date.parse(e.startsAt) <= at && Date.parse(e.endsAt) > at).length,
    },
    requests,
    get index() { return engine.searchIndexRevision(); },
    get loads() { return loads; },
    get seeds() { return seeds; },
    folder: (id: string) => mirror.get<EngineMessage>("message", id)?.folder,
    get unread() { return mirror.get<EngineMessage>("message", "inbox-4")?.unread; },
  };
}
declare global {
  interface Window { budget: ReturnType<typeof readBudget> }
}
if (budget) window.budget = readBudget();
const settings = budget ? mailSettings({ ...NO_PANE_PARTS, general: () => <GeneralPane model={generalState()} /> }) : "none";
writeMailboxChip("acct-1", true);
const { host } = fakeHost({
  engine,
  service: "self",
  scope: "acct-1",
  window: viewport,
  above: MailGround,
  overs: { palette: paletteOver },
  places: settings === "none" ? mailPlaces() : { ...mailPlaces(), settings },
  wires: budget ? { calendar: {
    ...worldOf({ state: null, signedOut: false, secondZone: false, refused: false }).port,
    events: () => events().map(record => ({ record, waiting: null, refusal: null, refusedWriteId: null })),
  } } : {},
  reader: mailReader({ body: letterBody, look: "none" }),
  products: "both",
  mailboxes: async () => roster,
  calendar: { ...calendar, useSwitchOffered: () => true, useSwitchHome: () => undefined },
});
createRoot(document.getElementById("root")!).render(
  <TextProvider locale="en" messages={(budget ? { ...words, ...calendarWords } : words) as unknown as Messages} timeZone="UTC">
    <Frame
      host={{
        ...host,
        capabilities: { ...host.capabilities, searchBy: "people" },
        device: { ...host.device, address: fragmentAddress(window) },
      }}
    />
  </TextProvider>,
);
