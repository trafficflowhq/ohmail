/**
 * THE TWO NOTICES' PAGE: a whole frame over the one composer and an engine that refuses every send for good,
 * for a browser walk that reads what a person sees when a letter did not leave — the frame's report and the
 * notice slot's kept refusal, at three widths and in two places. The address carries the room (`room=phone`,
 * `room=820`, `room=desktop`); the walk drives the page through `window.__probe`.
 */
import type { EngineDraft, EngineMessage, EngineMutation, SyncChange } from "@ohmail/wire";
import {
  MemoryMirrorStore,
  MutationRejectedError,
  OhmailEngine,
  mutationEffects,
  type MirrorStore,
} from "@ohmail/client-engine";
import { createRoot } from "react-dom/client";
import { type ReactNode, useEffect } from "react";
import { useComposer } from "@ohmail/app-logic/writing/composer-record";
import { COMPOSE_SEND_KEY } from "@ohmail/app-logic/writing/mail-send";
import type { ShellCompose } from "@ohmail/app-logic/writing/shell-compose";
import { MailGround } from "@ohmail/app/mail";
import {
  Frame,
  useFrame,
  useReport,
  type FrameCommands,
  type FrameHost,
  type FramePlaces,
  type PlaceEntry,
  type PlaceId,
} from "@ohmail/app/frame";
import { type ReaderEntry, type WindowFacts } from "@ohmail/app/host";
import { TextProvider, type Messages } from "@ohmail/app/text";
import { fakeHost } from "../../../../packages/app/test/support/fake-host.js";
import {
  fakeAddress,
  fakeWindow,
  ROOMS,
  type FakeAddress,
} from "../../../../packages/app/test/support/fake-window.js";
import words from "../../messages/en.json" with { type: "json" };

const NOW = new Date("2026-09-27T09:00:00.000Z");
const SENDER = "colleague@example.invalid";
let seq = 0;

const message = (id: string): EngineMessage =>
  ({
    id, accountId: "a1", mailboxId: "mb1", threadId: `t-${id}`, folder: "INBOX",
    subject: `Subject ${id}`, from: { address: SENDER, name: "The colleague" },
    to: [{ address: "me@example.invalid", name: "Me" }], cc: [],
    date: "2026-09-27T08:29:00.000Z", unread: false, snippet: `snippet of ${id}`,
    labels: [],
    updatedAt: "2026-09-27T08:29:00.000Z",
  }) as unknown as EngineMessage;

const ROSTER = [
  {
    id: "mb1", address: "me@example.invalid", status: "connected", errorCode: null,
    disabledReason: null, syncBlockedReason: null, syncBlockedSince: null,
    lastSyncAt: "2026-09-27T08:59:00.000Z", createdAt: "2026-09-01T00:00:00.000Z",
    organizerRole: "organizer" as const,
    organizedBy: null, organizeConsentedAt: "2026-09-01T00:00:00.000Z",
  },
];

/** The engine over a mirror in memory whose server refuses every `mail_send` for good, naming its row. */
async function engineOverRefusing(): Promise<{ engine: OhmailEngine; store: MirrorStore; sends: EngineMutation[] }> {
  const sends: EngineMutation[] = [];
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges([
    {
      type: "rule", op: "create", id: "r-colleague", seq: ++seq, updatedAt: NOW.toISOString(),
      entity: {
        id: "r-colleague", kind: "sender", match: SENDER,
        destination: "INBOX", enabled: true, createdAt: "2026-09-01T00:00:00.000Z",
      },
    } as SyncChange,
    {
      type: "message", op: "create", id: "m1", seq: ++seq, updatedAt: NOW.toISOString(), entity: message("m1"),
    } as SyncChange,
  ]);
  const engine = new OhmailEngine({
    store,
    now: () => NOW,
    adapter: {
      sync: async () => ({
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: store.getCursor(),
        hasMore: false,
        serverTime: NOW.toISOString(),
      }),
      mutate: async (m: EngineMutation) => {
        if (m.kind === "mail_send") {
          sends.push(m);
          let rowId = m.draftId ?? null;
          if (rowId === null) {
            rowId = `row-${++seq}`;
            await store.applyChanges([
              {
                type: "draft", op: "create", id: rowId, seq: ++seq, updatedAt: NOW.toISOString(),
                entity: {
                  id: rowId, mailboxId: "mb1", threadId: null, inReplyToMessageId: null, rationale: null,
                  status: "draft", subject: m.subject ?? "", body: m.body, html: m.html ?? null,
                  to: m.to ?? [], cc: m.cc ?? [], bcc: m.bcc ?? [],
                  createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
                },
              } as SyncChange,
            ]);
          }
          throw new MutationRejectedError("The receiving server refused this message.", {
            status: 409, code: "send_failed", retryable: false, entityId: rowId,
          });
        }
        const changes = mutationEffects(store, m, { now: () => NOW, uuid: () => `id-${++seq}` })
          .map((e) => ({
            type: e.type,
            op: e.entity === null ? "delete" : e.move ? "move" : "update",
            id: e.id, seq: ++seq, updatedAt: NOW.toISOString(), entity: e.entity,
            ...(e.move ? { move: e.move } : {}),
          })) as SyncChange[];
        await store.applyChanges(changes);
        const entityId = m.kind === "draft_save" ? (m.draftId ?? changes[0]?.id) : undefined;
        return {
          changes, seq: changes[changes.length - 1]?.seq ?? null, ...(entityId ? { entityId } : {}),
        };
      },
      withdrawSend: async () => ({ outcome: "unsupported" as const }),
      fetchBody: async () => null,
    },
  } as never);
  await engine.start();
  return { engine, store, sends };
}

/** One thing on the page that says the letter did not leave, as one 100 ms sample sees it. */
interface Said {
  cls: string;
  /** Its fade has begun: the report is on its way out. */
  leaving: boolean;
  visible: boolean;
  open: boolean;
}
/** What the page saw at one instant of the walk. */
interface Sample {
  ms: number;
  place: string;
  said: Said[];
  /** The send line's item ids at that instant: what the notice slot has to say. */
  line: string[];
}

/** What the walk reads: the composer record, the commands, the wire, and the rows. */
interface Probe {
  ready: boolean;
  composer: ShellCompose | null;
  commands: FrameCommands | null;
  address: FakeAddress | null;
  sends: EngineMutation[];
  /** Every draft row on the mirror, with its words and whom it is for. */
  rows: () => { id: string; subject: string; body: string; to: string[] }[];
  write: (to: string, subject: string, body: string) => Promise<void>;
  send: () => void;
  go: (place: PlaceId, open?: string | null) => void;
  refusal: () => { id: string; subject: string; body: string } | undefined;
  /** The place standing now — the surface the person is at. */
  place: () => string;
  /** The frame's own report: whatever answers a press says through it, and it takes the place of the report that stands. */
  report: (message: string, options?: { action?: string; onAction?: () => void }) => void;
  /** A reply's letter, written and sent: another refusal, on the lane of the letter it answers. Says how it went. */
  reply: (body: string) => Promise<string>;
  /** Start watching: what says the refusal, every 100 ms, with the place the person stands at. */
  watch: () => void;
  /** What the watch has seen so far. */
  samples: () => Sample[];
  /** What stands right now: every status element, the send line's items, and the rows the drafts keep. */
  snapshot: () => Snapshot;
}

/** What stands at one instant, for a failure to say what it saw. */
interface Snapshot {
  statuses: { cls: string; text: string }[];
  line: { id: string; key: string; state: string; row: string | null }[];
  kept: string[];
}

/** The place standing now, as the walk reads it: which surface the person is at. */
let placeNow: string = "ohbox";
/** A sentence that says letters did not leave: one letter's, or the count of several. */
const saysTheRefusal = (text: string): boolean => /not sent|weren't sent/i.test(text);
/** What says the letter did not leave at this instant. */
const saying = (): Said[] =>
  [...document.querySelectorAll<HTMLElement>('[role="status"]')]
    .filter((el) => saysTheRefusal(el.textContent ?? ""))
    .map((el) => {
      const box = el.getBoundingClientRect();
      return {
        cls: el.className,
        leaving: el.hasAttribute("data-leaving"),
        visible:
          el.checkVisibility() &&
          box.top < window.innerHeight &&
          box.bottom > 0 &&
          box.left < window.innerWidth &&
          box.right > 0,
        open: [...el.querySelectorAll<HTMLButtonElement>("button")].some(
          (b) => (b.textContent ?? "").trim() === "Open",
        ),
      };
    });
let watched: Sample[] = [];
let watcher: ReturnType<typeof setInterval> | null = null;

const probe: Probe = {
  ready: false,
  composer: null,
  commands: null,
  address: null,
  sends: [],
  rows: () => [],
  write: async () => undefined,
  send: () => undefined,
  go: () => undefined,
  refusal: () => undefined,
  place: () => placeNow,
  report: () => undefined,
  reply: async () => "",
  watch: () => undefined,
  samples: () => watched,
  snapshot: () => ({ statuses: [], line: [], kept: [] }),
};
(window as unknown as { __probe: Probe }).__probe = probe;

/** What the send line holds at this instant, by item id: what the notice slot has to say. */
const lineIds = (): string[] => (probe.composer?.mailSend.line() ?? []).map((item) => item.id);

/** The place under the composer, as the walk's own places are: it reads the composer and stands still. */
function Reads(): ReactNode {
  const composer = useComposer();
  const { commands, route } = useFrame();
  const report = useReport();
  probe.composer = composer;
  probe.commands = commands;
  probe.report = report;
  placeNow = route.place;
  return <output>{`at ${route.place}`}</output>;
}

/**
 * WHERE THE LETTER IS WRITTEN — the frame's compose surface (the composer's "compose" place is the
 * frame's `write`). While it stands on screen the compose lane is shown, as the real editor does when
 * it mounts (`Letter.tsx`: `showSend(COMPOSE_SEND_KEY)`): while the editor stands, no other surface
 * may say the letter's refusal a second time; when the person leaves the letter, it unmounts.
 */
function Writing(): ReactNode {
  const composer = useComposer();
  const { commands, route } = useFrame();
  const report = useReport();
  probe.composer = composer;
  probe.commands = commands;
  probe.report = report;
  placeNow = route.place;
  useEffect(() => composer.showSend(COMPOSE_SEND_KEY, () => true), [composer]);
  return <output>{`at ${route.place}`}</output>;
}

const q = new URLSearchParams(location.search);
/** Without a Drafts place the frame has nowhere to send a person to see their kept drafts. */
const noDrafts = q.get("nodrafts") === "1";

const wide = (id: PlaceId): PlaceEntry => ({
  id,
  body: `reads-${id}`,
  rail: null,
  panes: { kind: "wide", Wide: Reads },
});

const READER: ReaderEntry = { Reading: () => <output>the reading column</output>, Actions: () => null };
const PLACES: Partial<FramePlaces> = {
  ohbox: { id: "ohbox", body: "ohbox", rail: null, panes: { kind: "columns", List: Reads, Reading: "reader" } },
  write: { id: "write", body: "reads-write", rail: null, panes: { kind: "wide", Wide: Writing } },
  ...(noDrafts ? {} : { drafts: wide("drafts") }),
  news: wide("news"),
};

const lang = q.get("lang") === "de" ? "de" : "en";
const root = document.documentElement;
root.setAttribute("data-face", q.get("face") === "mono" ? "mono" : "paper");
root.setAttribute("data-theme", q.get("scheme") === "dark" ? "dark" : "light");
root.setAttribute("lang", lang);

/* The room the frame reads the window as: a named room, or a width the walk asks for. */
const roomName = q.get("room") ?? "desktop";
const room: WindowFacts =
  roomName in ROOMS
    ? { ...ROOMS[roomName as keyof typeof ROOMS], posture: "flat", reducedMotion: false }
    : { width: Number(roomName.split("x")[0]) || 820, height: 900, pointer: "coarse", posture: "flat", reducedMotion: false };

const address = fakeAddress("#/ohbox");
void engineOverRefusing().then(({ engine, sends }) => {
  probe.sends = sends;
  probe.rows = () =>
    engine
      .read()
      .list<EngineDraft>("draft")
      .map((d) => ({ id: d.id, subject: d.subject ?? "", body: d.body ?? "", to: d.to.map((p) => p.address) }));
  probe.refusal = () => {
    const rows = probe.rows();
    return rows.length === 1 ? rows[0] : rows.at(-1);
  };
  const { host } = fakeHost({
    engine,
    service: "managed",
    scope: "acc-a",
    places: PLACES,
    reader: READER,
    above: MailGround,
    mailboxes: async () => ROSTER as never,
    window: fakeWindow(room),
    address,
  });
  probe.address = address;
  /** Waits for a fact of the record to be there: the paint that carries it, not a counted sleep. */
  const settled = async (until: () => boolean): Promise<boolean> => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (until()) return true;
      await new Promise<void>((resolve) => setTimeout(resolve, 40));
    }
    return false;
  };
  probe.write = async (to: string, subject: string, body: string) => {
    const composer = probe.composer;
    if (composer === null) throw new Error("the composer has not read yet");
    await composer.onComposeFields({ ...composer.compose, to, subject, body });
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (Object.keys(localStorage).some((key) => (localStorage.getItem(key) ?? "").includes(body))) {
          clearInterval(timer);
          resolve();
        }
      }, 40);
    });
  };
  probe.send = () => {
    void probe.composer?.sendCompose();
  };
  probe.go = (place: PlaceId, open?: string | null) => {
    probe.commands?.go(open === undefined ? { place } : { place, open });
  };
  /* Another letter, another lane: a reply to the letter in the inbox, sent and refused like the first. */
  probe.reply = async (body: string): Promise<string> => {
    if (probe.composer === null) return "the composer has not read yet";
    /* The letter is read first: a reply's audience is worked out from the letter its reader holds. */
    probe.go("ohbox", "m1");
    await probe.composer.openReply("m1");
    /* The reply's editor opens on the lane's own beat, and the lane's own words arrive with it: the words
       are set until the record holds them twice running, so a press reads them and not an empty editor. */
    let steady = 0;
    for (let attempt = 0; attempt < 20 && steady < 2; attempt += 1) {
      await probe.composer.onReplyBody({ text: body, html: "" });
      if (await settled(() => probe.composer?.replyBody.text === body)) steady += 1;
      else steady = 0;
    }
    if (probe.composer.replyBody.text !== body)
      return `the reply's words did not stay ("${probe.composer.replyBody.text.slice(0, 24)}")`;
    const before = probe.sends.length;
    probe.composer.sendReply("m1");
    const went = await settled(() => probe.sends.length > before);
    return went
      ? "sent"
      : `no send: mode ${probe.composer.replyMode}, body "${probe.composer.replyBody.text.slice(0, 24)}", plan ${
          probe.composer.replyPlan === null ? "null" : "set"
        }, phase ${probe.composer.replySendState("m1").phase}`;
  };
  probe.snapshot = () => ({
    statuses: [...document.querySelectorAll<HTMLElement>('[role="status"]')].map((el) => ({
      cls: el.className,
      text: (el.textContent ?? "").trim().slice(0, 120),
    })),
    line: (probe.composer?.mailSend.line() ?? []).map((item) => ({
      id: item.id,
      key: item.key,
      state: item.state,
      row: item.left?.rowId ?? null,
    })),
    kept: [...(probe.composer?.mailSend.refused().keys() ?? [])],
  });
  probe.watch = () => {
    if (watcher !== null) clearInterval(watcher);
    watched = [];
    const from = Date.now();
    watcher = setInterval(() => {
      watched.push({ ms: Date.now() - from, place: placeNow, said: saying(), line: lineIds() });
    }, 100);
  };
  createRoot(document.getElementById("root")!).render(
    <TextProvider locale={lang} messages={words as unknown as Messages} timeZone="UTC">
      <Frame host={host as FrameHost} />
    </TextProvider>,
  );
  probe.ready = true;
});