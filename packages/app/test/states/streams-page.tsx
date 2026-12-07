/**
 * News and Receipts in a real browser over the registered mail ground and an in-memory mailbox.
 * The page exposes the engine's live read mutations and its anchored leave commits.
 */
import { FixtureReport } from "./report-fixture.js";
import { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { waterlineIdOf } from "../../../../test/support/engine-fixtures.js";
import { useStreamModel, type StreamLook } from "@ohmail/app-logic/streams";
import { Frame } from "../../src/frame/Frame.js";
import { MailGround, mailPlaces, mailReader } from "../../src/mail/index.js";
import { letterBody } from "../../src/reader/body/index.js";
import type { PaneProps } from "../../src/frame/contract.js";
import { StreamReading } from "../../src/stream/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeAppearance, fakeWindow, ROOMS } from "../support/fake-window.js";
import { FRAME_WORDS } from "../support/frame-words.js";
import { fakeMail, letter } from "../reader/support/fake-mail.js";
import sharedEn from "../../messages/shared.en.json" with { type: "json" };
import sharedDe from "../../messages/shared.de.json" with { type: "json" };
import newsEn from "../../messages/news.en.json" with { type: "json" };
import newsDe from "../../messages/news.de.json" with { type: "json" };
import receiptsEn from "../../messages/receipts.en.json" with { type: "json" };
import receiptsDe from "../../messages/receipts.de.json" with { type: "json" };
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import readerDe from "../../messages/reader.de.json" with { type: "json" };

const WORDS: Readonly<Record<"en" | "de", Messages>> = {
  en: { ...FRAME_WORDS.en, ...sharedEn, ...newsEn, ...receiptsEn, ...readerEn } as Messages,
  de: { ...FRAME_WORDS.de, ...sharedDe, ...newsDe, ...receiptsDe, ...readerDe } as Messages,
};

const q = new URLSearchParams(location.search);
const lang = q.get("lang") === "de" ? "de" : "en";
const place = q.get("place") === "receipts" ? "receipts" : "news";
const device = (q.get("device") ?? "desktop") as keyof typeof ROOMS;
const room = ROOMS[device] ?? ROOMS.desktop;
const size = { width: window.innerWidth || room.width, height: window.innerHeight || room.height };

const short = q.get("body") === "short";
const designed = q.get("body") === "designed";
const design =
  '<table width="600" bgcolor="#fff"><tr><td style="height:240px">Weekend edition</td></tr>' +
  '<tr><td style="height:320px"><a href="https://subscriptions.example.test/leave">Unsubscribe here</a></td></tr></table>';
const folder = place === "news" ? "ohmail/News" : "ohmail/Receipts";
const sender = "editor@example.org";
const fresh = 12;
const letters = Array.from({ length: 30 }, (_, index) => {
  const id = `n${index}`;
  const date = new Date(Date.UTC(2026, 10, 10, 9) - index * 3_600_000).toISOString();
  return letter(id, {
    subject: `Issue ${index}`,
    from: { name: `Sender ${index}`, address: sender },
    date,
    arrivedAt: date,
    folder,
    unread: true,
    body: designed
      ? undefined
      : short
        ? "Thank you for reading."
        : Array.from(
            { length: 5 },
            (_, i) => `Paragraph ${i + 1} of ${id}: what the issue says this week.`,
          ).join("\n\n"),
  });
});
const mail = fakeMail(
  letters,
  [],
  designed
    ? Object.fromEntries(
        letters.map(({ id }) => [id, { state: "ready", text: "Weekend edition", html: design }]),
      )
    : {},
  {
    [`view_meta:${waterlineIdOf(place === "news" ? "reads" : "receipts")}`]: {
      newestSeenId: letters[fresh]!.id,
    },
    "rule:stream": {
      id: "stream",
      kind: "sender",
      match: sender,
      destination: folder,
      priority: 0,
      provenance: "manual",
      enabled: true,
      stats: { hits: 0, lastHitAt: null, demotions: 0 },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  },
);
export interface TimedStreamRead {
  id: string;
  at: number;
  since: number | null;
}

const carried: string[] = [];
const rests: TimedStreamRead[] = [];
const displayed: TimedStreamRead[] = [];
let earned: () => string[] = () => [];

function visibleLeads(look: StreamLook | null, previous: ReadonlyMap<string, number>): Map<string, number> {
  const visible = new Map<string, number>();
  if (!look) return visible;
  const bottom = look.scrollTop + look.viewHeight;
  for (const item of look.items) {
    const lead = item.lines?.lead;
    if (item.ready && lead && lead.top >= look.scrollTop - 0.5 && lead.bottom <= bottom + 0.5)
      visible.set(item.id, previous.get(item.id) ?? look.at);
  }
  return visible;
}

function ObservedReading(props: PaneProps) {
  const { read } = useStreamModel();
  useLayoutEffect(() => {
    earned = () => letters.filter((letter) => read.rule.read(letter.id)).map((letter) => letter.id);
    const { look, rest, previewDwell } = read.rule;
    let lastTop: number | null = null;
    let lastScrollAt: number | null = null;
    let leads = new Map<string, number>();
    read.rule.look = (...args) => {
      const [{ scrollTop, at }] = args;
      if (lastTop !== scrollTop) lastScrollAt = at;
      lastTop = scrollTop;
      const ids = look(...args);
      carried.push(...ids);
      return ids;
    };
    read.rule.rest = (...args) => {
      const ids = rest(...args);
      const [{ at }] = args;
      rests.push(...ids.map((id) => ({ id, at, since: lastScrollAt })));
      return ids;
    };
    read.rule.previewDwell = (...args) => {
      const [observation] = args;
      leads = visibleLeads(observation, leads);
      const ids = previewDwell(...args);
      if (observation) {
        displayed.push(...ids.map((id) => ({ id, at: observation.at, since: leads.get(id) ?? null })));
      }
      return ids;
    };
    return () => {
      earned = () => [];
      Object.assign(read.rule, { look, rest, previewDwell });
    };
  }, [read.rule]);
  return <StreamReading {...props} />;
}

Object.defineProperties(globalThis, {
  streamReadEvidence: { get: () => earned() },
  streamReadReasons: { get: () => ({ carried, rests, displayed }) },
  streamRestReads: { get: () => rests.map(({ id }) => id) },
  streamDisplayedReads: { get: () => displayed.map(({ id }) => id) },
  streamWrites: {
    get: () =>
      mail.mutations.flatMap((mutation) => {
        if (mutation.kind === "feed_mark_seen" && !mutation.upToId) return [mutation.messageIds];
        if (mutation.kind === "mark_seen" && !mutation.unread) return [mutation.messageIds];
        return [];
      }),
  },
  streamLeaves: {
    get: () => mail.mutations.filter((mutation) => mutation.kind === "feed_mark_seen" && mutation.upToId),
  },
  streamPageHide: {
    value: () => window.dispatchEvent(new Event("pagehide")),
  },
});

const places = mailPlaces();
const news = places.news;
const observedPlaces =
  typeof news === "object" && news.panes.kind === "columns"
    ? { ...places, news: { ...news, panes: { ...news.panes, Reading: ObservedReading } } }
    : places;
const address = fakeAddress(place === "news" ? "#/reads" : "#/receipts");
const { host } = fakeHost({
  engine: mail.engine,
  service: "self",
  scope: "acct-1",
  above: q.has("recovery")
    ? (props) => (
        <MailGround {...props}>
          <FixtureReport />
          {props.children}
        </MailGround>
      )
    : MailGround,
  places: observedPlaces,
  ...(short || designed ? { reader: mailReader({ body: letterBody, look: "none" }) } : {}),
  appearance: fakeAppearance({ face: "paper", scheme: q.get("scheme") === "dark" ? "dark" : "light" }),
  window: fakeWindow({ ...room, ...size, posture: "flat", reducedMotion: true }),
  address,
});

createRoot(document.getElementById("root")!).render(
  <TextProvider locale={lang} messages={WORDS[lang]} timeZone="Europe/Zurich">
    <Frame host={host} />
  </TextProvider>,
);
