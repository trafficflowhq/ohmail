/** The registered mail frame and its shared stream seats over a known mailbox. */
import { render } from "@testing-library/react";
import type { EngineMessage } from "@ohmail/wire";
import { EngineContext } from "@ohmail/app-logic/engine";
import type { SyncStatus } from "@ohmail/app-logic/session/sync-scheduler";
import type { EntityReader } from "@ohmail/client-engine";
import { Frame } from "../../src/frame/Frame.js";
import { useFrame } from "../../src/frame/commands.js";
import type { PlaceEntry } from "../../src/frame/contract.js";
import { MailGround, mailPlaces, mailReader } from "../../src/mail/index.js";
import { readerEntry, type ReaderBody } from "../../src/reader/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import draftsEn from "../../messages/drafts.en.json" with { type: "json" };
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import historyEn from "../../messages/history.en.json" with { type: "json" };
import pilesEn from "../../messages/piles.en.json" with { type: "json" };
import tagsEn from "../../messages/tags.en.json" with { type: "json" };
import writeEn from "../../messages/write.en.json" with { type: "json" };
import newsEn from "../../messages/news.en.json" with { type: "json" };
import receiptsEn from "../../messages/receipts.en.json" with { type: "json" };
import { bodyDouble, fakeMail, letter, WORDS } from "../reader/support/mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";

const MESSAGES = {
  ...WORDS.en,
  ...draftsEn,
  ...frameEn,
  ...historyEn,
  ...pilesEn,
  ...tagsEn,
  ...writeEn,
  ...newsEn,
  ...receiptsEn,
} as Messages;

function rule(id: string, match: string, destination: string) {
  return {
    [`rule:${id}`]: {
      id,
      kind: "sender",
      match,
      destination,
      priority: 0,
      provenance: "manual",
      enabled: true,
      stats: { hits: 0, lastHitAt: null, demotions: 0 },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  };
}
const RULES = {
  ...rule("r-news", "editor@weekly.example", "ohmail/News"),
  ...rule("r-receipts", "orders@shop.example", "ohmail/Receipts"),
  ...rule("r-ben", "ben@kiln.example", "INBOX"),
};

/** Nine in the morning, UTC, on the 2026-11 day `d`. */
const day = (d: number): string => new Date(Date.UTC(2026, 10, d, 9)).toISOString();
export const issue = (id: string, d: number, over: Partial<EngineMessage> = {}) =>
  letter(id, {
    subject: `Issue ${d}`,
    folder: "ohmail/News",
    from: { name: "The Weekly", address: "editor@weekly.example" },
    date: day(d),
    arrivedAt: day(d),
    ...over,
  });
export const receipt = (id: string, d: number, over: Partial<EngineMessage> = {}) =>
  letter(id, {
    subject: `Order ${d}`,
    folder: "ohmail/Receipts",
    from: { name: "Shop", address: "orders@shop.example" },
    date: day(d),
    arrivedAt: day(d),
    ...over,
  });
const NEWS = [issue("n0", 10, { unread: false }), issue("n1", 11), issue("n2", 12), issue("n3", 13)];
/** Four receipts, newest first: r3, r2, r1, r0. */
const RECEIPTS = [receipt("r0", 10), receipt("r1", 11), receipt("r2", 12), receipt("r3", 13)];
export function hitAt(to: PlaceEntry["id"], open: string): PlaceEntry {
  function Hit() {
    const { commands } = useFrame();
    return (
      <button type="button" onClick={() => commands.go({ place: to, open } as never, { entered: true })}>
        Open the hit
      </button>
    );
  }
  return { id: "search", body: "search", rail: null, panes: { kind: "wide", Wide: Hit } };
}

export function mountStreamFrame(o: {
  at: string;
  phone?: boolean;
  mailboxes?: Parameters<typeof fakeHost>[0]["mailboxes"];
  letters?: readonly EngineMessage[];
  olderReceipt?: EngineMessage;
  bodies?: Readonly<Record<string, unknown>>;
  consent?: NonNullable<Parameters<typeof fakeHost>[0]["wires"]>["consent"];
  scope?: string;
  overs?: Parameters<typeof fakeHost>[0]["overs"];
  catalogue?: Messages;
  hit?: PlaceEntry;
  withReply?: boolean;
  readerBody?: ReaderBody;
  /** The sync loop's state, as a shell's engine provider above the frame says it; absent, the host's settled one. */
  sync?: SyncStatus;
  rows?: Readonly<Record<string, unknown>>;
  mirror?: EntityReader;
  onPull?: () => void;
}) {
  const freshMail = (letters: readonly EngineMessage[] = o.letters ?? [...NEWS, ...RECEIPTS]) =>
    fakeMail(letters, [], o.bodies, { ...RULES, ...o.rows });
  const mail = freshMail();
  if (o.olderReceipt) {
    const row = o.olderReceipt;
    mail.engine.listOlderAvailable = () => true;
    mail.engine.storeCoverage = () => ({ state: "unknown" });
    mail.engine.listOlder = async () => ({ state: "ready", items: [row], nextCursor: null });
    mail.engine.storePageRow = (message) => message;
  }
  if (o.onPull) {
    const { onPull } = o;
    mail.engine.pullAvailable = () => true;
    mail.engine.syncOnce = async () => undefined;
    mail.engine.requestPull = async () => {
      onPull();
      return null;
    };
  }
  const { mirror } = o;
  if (mirror) {
    mail.engine.read = () => mirror;
    mail.engine.verbRead = () => mirror;
  }
  const address = fakeAddress(o.at);
  const body = o.readerBody ?? bodyDouble().body;
  const { host } = fakeHost({
    engine: mail.engine,
    service: "self",
    scope: o.scope ?? "acct-1",
    wires: o.consent ? { consent: o.consent } : undefined,
    places: { ...mailPlaces(), ...(o.hit ? { search: o.hit } : {}) },
    above: MailGround,
    overs: o.overs,
    reader: o.withReply
      ? mailReader({ body, look: "none" })
      : readerEntry({
          body,
          files: "none",
          pictures: "none",
          look: "none",
          sentCopy: "none",
          reply: "none",
          invitation: "none",
        }),
    ...(o.mailboxes ? { mailboxes: o.mailboxes } : {}),
    window: fakeWindow(o.phone ? "phone" : "desktop"),
    address,
  });
  const forAccount = (scope: string | null, engine = mail.engine, account = host.session.account) => (
    <TextProvider locale="en" messages={o.catalogue ?? MESSAGES} timeZone="Europe/Zurich">
      <Frame host={{ ...host, engine, session: { ...host.session, scope, account } }} />
    </TextProvider>
  );
  const frame = forAccount(host.session.scope);
  const over = (sync: SyncStatus) => (
    <EngineContext.Provider value={{ engine: mail.engine, demo: false, serverDemo: false, sync }}>
      {frame}
    </EngineContext.Provider>
  );
  const page = render(o.sync ? over(o.sync) : frame);
  return {
    mail,
    address,
    page,
    again: (sync: SyncStatus) => page.rerender(over(sync)),
    switchAccount: (scope: string) => page.rerender(forAccount(scope)),
    replaceEngine: (scope = host.session.scope, letters?: readonly EngineMessage[]) => {
      const replacement = freshMail(letters);
      page.rerender(forAccount(scope, replacement.engine, scope));
      return replacement;
    },
  };
}
