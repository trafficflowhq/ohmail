/**
 * THE READER'S REGISTERED STATES, drawn by address through the real frame over the fake host: the reading column is
 * the reader with the body's own renderer, over a fake engine holding the reading screen's letters. The address
 * carries the reference's words (`open=lt-…`, `state=…`, `device=…`, `face=mono`, `scheme=dark`) and `lang`.
 * The list beside it is a stand-in drawn from the kit's rows: the reference's "Reading" list is its own catalogue,
 * no place of the product.
 */
import { newsletter } from "./newsletter.js";
import { useZoneNav } from "@ohmail/app-logic/keys";
import { useSearchList } from "@ohmail/app-logic/search";
import type { LocalSearchResult } from "@ohmail/client-engine";
import { ConsentContext, type ConsentRow } from "@ohmail/app-logic/consent";
import type { EngineMessage } from "@ohmail/wire";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@ohmail/ui/theme";
import { GroupHeading, ListHead, Row, Rows } from "@ohmail/ui/mail";
import type { PictureSeam } from "@ohmail/app-logic/reader";
import { PresentedMirrorContext } from "@ohmail/app-logic/reading";
import { markSessionDead } from "@ohmail/app-logic/session/session-truth";
import { BrowserGeneralPane } from "../../src/settings/browser/GeneralSettings.js";
import { fragmentAddress } from "../../src/host/browser/address.js";
import { browserWindowFacts } from "../../src/host/browser/window-facts.js";
import { Frame } from "../../src/frame/Frame.js";
import { useFrame, useRailModel } from "../../src/frame/commands.js";
import type { PaneProps, PlaceEntry, RailModel } from "../../src/frame/contract.js";
import { NONE } from "../../src/host/index.js";
import { SearchAbove, SearchList } from "../../src/search/index.js";
import { blankOf as searchBlank } from "../../src/search/blank.js";
import {
  readerEntryFrom,
  type ReaderFile,
  type ReaderFiles,
  type ReaderReply,
} from "../../src/reader/index.js";
import { letterBody } from "./reader-body-part.mjs";
import { fillOver, TextProvider, useText, type Messages } from "../../src/text/index.js";
import { fakeMail } from "../reader/support/fake-mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeAppearance, fakeWindow, ROOMS } from "../support/fake-window.js";
import { FRAME_WORDS } from "../support/frame-words.js";
import { engineLetter, GROUPS, LETTERS, NOW } from "./reader-world.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };
import searchDe from "../../messages/search.de.json" with { type: "json" };
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import readerDe from "../../messages/reader.de.json" with { type: "json" };
import sharedEn from "../../messages/shared.en.json" with { type: "json" };
import sharedDe from "../../messages/shared.de.json" with { type: "json" };
import ohboxEn from "../../messages/ohbox.en.json" with { type: "json" };
import ohboxDe from "../../messages/ohbox.de.json" with { type: "json" };
import screenerEn from "../../messages/screener.en.json" with { type: "json" };
import screenerDe from "../../messages/screener.de.json" with { type: "json" };
import trashEn from "../../messages/trash.en.json" with { type: "json" };
import trashDe from "../../messages/trash.de.json" with { type: "json" };
import doorsEn from "../../messages/doors.en.json" with { type: "json" };
import doorsDe from "../../messages/doors.de.json" with { type: "json" };
import tagsEn from "../../messages/tags.en.json" with { type: "json" };
import tagsDe from "../../messages/tags.de.json" with { type: "json" };

import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import settingsDe from "../../messages/settings.de.json" with { type: "json" };
import generalEn from "../../messages/settings-general.en.json" with { type: "json" };
import generalDe from "../../messages/settings-general.de.json" with { type: "json" };

/* The reference is drawn on Tuesday 10 November 2026: the page's clock starts there and runs on, so the read
   rule's dwell still passes. `newyear`: the second day of the next year, when every letter is of another year.
   `nameless`: senders without a name, the third with a long address. */
const q = new URLSearchParams(location.search);
const Real = Date;
const SHIFT = (q.has("newyear") ? Real.UTC(2027, 0, 2, 9) : NOW.getTime()) - Real.now();
globalThis.Date = class extends Real {
  constructor(...args: ConstructorParameters<typeof Date>) {
    super(...((args.length > 0 ? args : [Real.now() + SHIFT]) as [number]));
  }
  static now(): number {
    return Real.now() + SHIFT;
  }
} as DateConstructor;

const lang = q.get("lang") === "de" ? "de" : "en";
const device = (q.get("device") ?? "desktop") as "desktop" | "phone" | "fold" | "foldl";
const room = device === "foldl" ? ROOMS.land : (ROOMS[device as keyof typeof ROOMS] ?? ROOMS.desktop);
/* The window the picture's row drew, read off the page: the frame lays out the room it is really given. */
const size = { width: window.innerWidth || room.width, height: window.innerHeight || room.height };
const open = q.get("open");
const state = q.get("state");
const searching = q.has("search");

/* The letters, each with the text state its address names. */
const letters = Object.entries(LETTERS).map(([id, p]) => engineLetter(id, p));
if (q.has("manyRecipients")) {
  const letter = letters.find((m) => m.id === open)!;
  const recipients = (field: string) =>
    ["Robin Beck", "Alex Frei", "Nadja Lehner", "Jonas Halter", "Flurina Caduff"].map((name, i) => ({
      name,
      address: `${field}-${i + 1}@studio.example`,
    }));
  letter.to = recipients("to");
  letter.cc = recipients("cc");
}
/* `read=1` (the read rule's own case, no reference draws it): a conversation of three unread letters, the first
   one long, so the two after it stand below the fold. */
const squareStates = q.get("read") === "squares";
if (q.get("read") === "1" || squareStates) {
  // `wordy`: lines long enough to wrap twice and more on a phone, and once on a wide window.
  const more = q.has("wordy")
    ? " Everybody brings a chair, a cup and one thing they made this autumn, and the kiln is opened at noon."
    : "";
  const LONG = Array.from(
    { length: 80 },
    (_, i) => `Line ${i + 1} of the plan for the open studio.${more}`,
  ).join("\n\n");
  const threadIds = q.has("history") ? ["rd-a", "rd-b", "rd-c", "rd-d", "rd-e"] : ["rd-a", "rd-b", "rd-c"];
  for (const [i, id] of threadIds.entries())
    letters.push({
      ...engineLetter(id, {
        from: q.has("nameless")
          ? ""
          : ["Jonas Halter", "Nadja Lehner", "Flurina Caduff", "Robin Beck", "Alex Frei"][i]!,
        address: [
          "jonas@lichtgrat.example",
          "nadja@erdton-atelier.example",
          q.has("nameless")
            ? "orders-and-deliveries@notices.haldenlicht.example"
            : "flurina@haldenlicht.example",
          "robin@studio.example",
          "alex@studio.example",
        ][i]!,
        subject: "Open studio: the plan",
        at: new Date(Date.UTC(2026, 10, 7 + i, 9)).toISOString().slice(0, 16),
        text:
          i === (q.has("quoted") && !q.has("solo") ? threadIds.length - 1 : 0)
            ? q.has("quoted")
              ? `${q.get("quoted") === "long" ? LONG.split("\n\n").slice(0, 30).join("\n\n") : "Agreed, see you there."}\n\n-----Original Message-----\nFrom: Nadja Lehner <nadja@erdton-atelier.example>\nSent: Tuesday, 3 November 2026 09:00\nTo: Jonas Halter <jonas@lichtgrat.example>\nSubject: Open studio: the plan\n\n${LONG}`
              : q.has("short")
                ? LONG.split("\n\n").slice(0, 10).join("\n\n")
                : LONG
            : i === 2 && q.has("history")
              ? LONG.replaceAll("the plan for the open studio", "the middle letter")
              : "Agreed, see you there.",
      }),
      threadId: q.has("solo") ? null : "t-plan",
      ...(squareStates && i === 1 ? { folder: "Sent" } : {}),
      unread: !squareStates || i !== 0,
    } as (typeof letters)[number]);
  if (q.has("framed")) {
    // The same letter with a layout of its own: it stands in a frame, whose height follows its text.
    const message = letters.find((letter) => letter.id === "rd-a")! as EngineMessage &
      Record<string, unknown>;
    const lines = LONG.split("\n\n").map((line) => `<p>${line}</p>`);
    message.body = undefined;
    (message as { wideHtml?: string }).wideHtml =
      `<table width="100%" bgcolor="#f4f4f4"><tr><td><table width="100%" style="background:#fff">` +
      `<tr><td style="padding:20px">${lines.join("")}</td></tr></table></td></tr></table>`;
  }
  if (q.get("wide") === "1") {
    const wideMarkup = (id: string) =>
      `<table width="1800"><tr><td><p>${id} wide notification</p>` +
      `<p>${"This notification keeps a deliberately wide table to exercise the reader column. ".repeat(18)}</p>` +
      `</td></tr></table>`;
    for (const id of ["rd-a", "rd-b", "rd-c"]) {
      const message = letters.find((letter) => letter.id === id)! as EngineMessage & Record<string, unknown>;
      message.body = undefined;
      (message as { wideHtml?: string }).wideHtml = wideMarkup(id);
    }
  }
}
/* `all=1` (the panel's own case, no reference draws it): the opened letter went to two more people, so the panel
   offers Reply all beside every other verb. */
if (q.get("all") === "1")
  for (const m of letters)
    if (m.id === open)
      Object.assign(m, {
        cc: [
          { name: "Jonas Halter", address: "jonas@lichtgrat.example" },
          { name: "Nadja Lehner", address: "nadja@erdton-atelier.example" },
        ],
      });
const WITHHELD: Record<string, string> = {
  "lt-emptied": "storage_cap",
  "lt-junk": "junk_filed",
  "lt-raw": "too_large",
  "lt-expunged": "expunged",
};
const bodies: Record<string, unknown> = {};
for (const m of letters) {
  const wideHtml = (m as EngineMessage & { wideHtml?: string }).wideHtml;
  if (wideHtml) bodies[m.id] = { state: "ready", text: m.snippet, html: wideHtml };
  const withheld = WITHHELD[m.id];
  const slow = m.id === "lt-slow" && (state === "loading" || state === "session" || state === null);
  if (withheld || slow) {
    (m as { body?: string }).body = undefined;
    /* An expunged text leaves no preview either: the server dropped it with the text (1.0's own sentence). */
    if (withheld === "expunged") (m as { snippet: string }).snippet = "";
    bodies[m.id] = withheld
      ? { state: "ready", withheld, text: "" }
      : { state: state === "loading" ? "loading" : "failed" };
  }
  /* Filed to Junk on the mail server: the folder the junk rule reads as filed, so it is no text on its way. */
  if (m.id === "lt-junk") (m as { folder: string }).folder = state === "wait" ? "INBOX" : "ohmail/Quarantine";
}
/* The account's tags: the journal carries one, so the head stands it and the panel offers Tag. */
const TAGS = {
  "tag:t-studio": { id: "t-studio", name: "Studio", hue: "moss" },
  "tag:t-kiln": { id: "t-kiln", name: "Kiln", hue: "clay" },
  "tag:workshop-opening": { id: "workshop-opening", name: "Workshop opening", hue: "moss" },
  "tag:volunteer-planning": { id: "volunteer-planning", name: "Volunteer planning", hue: "clay" },
  "tag:garden": { id: "garden", name: "Garden", hue: "moss" },
};
for (const m of letters) (m as { labels: string[] }).labels = LETTERS[m.id]?.tag ? ["t-studio"] : [];
/* `hostile=1` (the requests' own case, no reference draws it): one conversation of four letters whose markup names
   pictures, styles, a typeface and a link on hosts of their own. Ben is let in; the second waits at the gate; the
   third's name claims a company; the fourth's address could not be confirmed. Pictures load by themselves. */
const hostile = q.get("hostile") === "1";
const HOSTILE = ["h-letin", "h-waiting", "h-claims", "h-unconfirmed"] as const;
if (hostile) {
  const markup = (id: string) =>
    `<style>@font-face{font-family:x;src:url(https://font.${id}.example/f.woff2)}` +
    `.b{background:url(https://css.${id}.example/bg.png)}</style>` +
    `<link rel="stylesheet" href="https://css.${id}.example/s.css">` +
    /* Nested layout tables: a designed letter, drawn in its own frame where its pictures are asked for. */
    `<table width="100%"><tr><td><table width="560"><tr><td>` +
    `<p class="b">Hello from ${id}.</p><img src="https://pix.${id}.example/a.png" alt="a" width="200" height="80">` +
    `<img src="https://pix.${id}.example/t.gif" width="1" height="1" alt="">` +
    `<p><a href="https://evil.${id}.example/x">https://bank.example/login</a></p>` +
    `</td></tr></table></td></tr></table>`;
  for (const [i, id] of HOSTILE.entries()) {
    const m = engineLetter(id, {
      from: ["Ben Arnold", "Stranger", "Bank Support", "Unconfirmed"][i]!,
      address: ["ben@kiln.example", "x@stranger.example", "support@bank-help.example", "who@unknown.example"][
        i
      ]!,
      subject: "Pictures, styles and a link",
      at: ["2026-11-06T09:00", "2026-11-07T09:00", "2026-11-08T09:00", "2026-11-09T09:00"][i]!,
      text: `Hello from ${id}.`,
    }) as EngineMessage & Record<string, unknown>;
    m.threadId = "t-hostile";
    m.remoteContent = "blocked";
    (m as { body?: string }).body = undefined;
    if (id === "h-waiting") m.physicalFolder = "ohmail/Screener";
    if (id === "h-claims") m.senderCheck = { reason: "impersonation", brand: "Bank", domainShared: false };
    if (id === "h-unconfirmed") m.senderCheck = { reason: "unverified", brand: "", domainShared: false };
    letters.push(m);
    bodies[id] = { state: "ready", text: `Hello from ${id}.`, html: markup(id) };
  }
}
/* The two designed letters whose reference shows a tracker kept out: their markup carries one, so the body says so. */
for (const id of ["lt-journal", "lt-order"]) {
  const m = letters.find((l) => l.id === id)!;
  const text = LETTERS[id]!.text;
  (m as { body?: string }).body = undefined;
  bodies[id] = {
    state: "ready",
    text,
    html: `<p>${text}</p><img src="https://pix.newsletter.example/open.gif" width="1" height="1" alt="">`,
  };
}
const rendering = q.get("rendering");
if (rendering && open) {
  const letter = letters.find((m) => m.id === open)!;
  (letter as { body?: string }).body = undefined;
  if (searching) (letter as { subject: string }).subject = "Route notes";
  const paragraphs = Array.from(
    { length: 80 },
    (_, i) => `Survey station ${i + 1} recorded the conditions beside the marsh.`,
  );
  const content =
    rendering === "long"
      ? paragraphs.map((text) => `<p style="margin-bottom: 38px">${text}</p>`).join("") +
        (q.has("solo") ? "" : "<blockquote><p>The previous survey recorded the tide.</p></blockquote>")
      : `<h2>Route notes</h2><p><a href="https://paths.example/outward">https://map.example/outward</a></p>` +
        `<p><a href="https://paths.example/return">https://map.example/return</a></p>`;
  const picture =
    rendering === "css-picture"
      ? "<style>.map-panel { background-image: url(https://pictures.example/map.png); }</style>" +
        '<div class="map-panel" style="width: 160px; height: 80px">Map panel</div>'
      : rendering === "picture"
        ? '<img src="https://pictures.example/map.png" width="160" height="80" alt="Map">'
        : "";
  const pixel =
    rendering === "picture" || rendering === "tracker" || rendering === "css-picture"
      ? '<img src="https://pictures.example/pixel.gif" width="1" height="1" alt="">'
      : "";
  bodies[open] = {
    state: "ready",
    text: rendering === "long" ? paragraphs.join("\n\n") : "Route notes",
    html: content + picture + pixel,
  };
}
if (q.has("winter") && open) {
  const letter = letters.find((m) => m.id === open)!;
  (letter as { body?: string }).body = undefined;
  const { text, html } = newsletter(q.get("winter") === "plain");
  const extraRows = q.get("winter") === "large" ? "<p>Artikel</p>".repeat(2000) : "";
  bodies[open] = { state: "ready", text, html: html + extraRows };
}
const threadGrowth = q.has("threadGrowth");
if (threadGrowth) {
  letters.push({
    ...engineLetter("growth-first", {
      from: "Ari",
      address: "ari@example.invalid",
      subject: "Plans for the community garden opening",
      at: new Date(Date.UTC(2026, 10, 7, 9)).toISOString().slice(0, 16),
      text: "Let's meet at the garden.",
    }),
    labels: q.has("growthTags") ? ["workshop-opening", "volunteer-planning", "garden"] : [],
  });
}
const mail = fakeMail(letters, ["lt-gone"], bodies, TAGS);
if (q.has("joins"))
  Object.assign(window, {
    letterJoins: () => {
      const date = new Date(Date.UTC(2026, 10, 9, 10)).toISOString();
      const letter = { ...letters.find(({ id }) => id === "rd-a")!, body: "Agreed, see you there.", date };
      mail.add({ ...letter, id: "rd-new", arrivedAt: date });
    },
  });
if (threadGrowth) {
  Object.assign(window, {
    addThreadReply: (sent: boolean) => {
      const first = letters.find(({ id }) => id === "growth-first")!;
      const threadId = "garden";
      mail.patch(first.id, { threadId });
      const date = new Date(Date.UTC(2026, 10, 7, 10)).toISOString();
      mail.add({
        ...first,
        id: "growth-reply",
        threadId,
        date,
        arrivedAt: date,
        from: sent
          ? { name: "Mila", address: "mila@lichtgrat.example" }
          : { name: "Sage", address: "sage@example.invalid" },
        folder: sent ? "Sent" : "INBOX",
        body: "See you there.",
        unread: !sent,
      });
    },
  });
}
if (searching) {
  const hit = letters.find((message) => message.id === open);
  Object.assign(mail.engine, {
    search: (query: string): LocalSearchResult => ({
      items:
        hit?.subject.toLowerCase() === query.toLowerCase() ? [{ message: hit, score: 1, matches: [] }] : [],
      similar: [],
      tier: "exact",
      facets: { folder: {}, sender: [], hasAttachment: { true: 0, false: 0 }, unread: { true: 0, false: 0 } },
      coverage: { messages: hit ? 1 : 0, full: 0 },
      indexing: false,
    }),
    resetStorePages: () => {},
    serverSearchAvailable: () => false,
    searchIndexRevision: () => 0,
    warmSearchIndex: async () => {},
  });
}
/* `state=session`: the server ended the session while the letter's text was on its way. */
if (state === "session") markSessionDead();
/* What the engine was asked to do, for a browser case that reads it. */
(globalThis as { readerMutations?: unknown }).readerMutations = mail.mutations;

/* The files of a letter, in the state the address names. */
/* Each state's fault as the engine names it: the tile's sentence follows the fault's class. */
const FAULTS: Record<string, { code: string | null; status?: number; retryable: boolean }> = {
  ohmail: { code: "internal", retryable: true },
  busy: { code: "mailbox_busy", retryable: true },
  server: { code: "mail_server_unreachable", retryable: true },
  unsecured: { code: "mail_server_not_secured", retryable: false },
  login: { code: "mail_server_login_refused", retryable: false },
  reconnect: { code: "mailbox_reconnect_required", retryable: false },
  signin: { code: "mailbox_not_signed_in", retryable: false },
  gone: { code: "not_found", retryable: false },
  refused: { code: null, status: 403, retryable: false },
  offline: { code: "network", retryable: true },
  session: { code: "unauthorized", retryable: false },
};
/* The sizes the reference's tiles print. */
const SIZES: Record<string, number> = {
  "ledger-2026.csv": 1_400_000,
  "menu-cards-proof-3.pdf": 1_100_000,
  "glaze-recipes.pdf": 240_000,
};
const fileOf = (name: string, i: number): ReaderFile => {
  const fault = i === 1 && state !== null ? FAULTS[state] : undefined;
  return {
    id: `f${i}`,
    filename: name,
    mimeType: name.endsWith(".pdf")
      ? "application/pdf"
      : name.endsWith(".csv")
        ? "text/csv"
        : "application/octet-stream",
    sizeBytes: SIZES[name] ?? 182_000 * (i + 1),
    inline: false,
    state: state === "fetching" && i === 1 ? "loading" : fault ? "failed" : "idle",
    ...(fault ? { code: fault.code, status: fault.status ?? null, retryable: fault.retryable } : {}),
  };
};
const files: ReaderFiles = {
  hold: () => () => undefined,
  itemsOf: (id) => {
    if (id === "lt-files" && state === "list")
      return { state: "failed", code: "failed", retryable: true, onRetry: () => undefined };
    const names = LETTERS[id]?.files ?? [];
    return { state: "ready", items: names.map(fileOf) };
  },
  open: () => undefined,
  ensure: () => undefined,
  downloadAll: () => undefined,
  downloadingAll: () => false,
  cidImagesOf: () => new Map(),
  needCidImages: () => undefined,
};

const REFUSED: Record<string, "gone" | "too_large" | "busy" | "unreachable" | "failed"> = {
  gone: "gone",
  large: "too_large",
  busy: "busy",
  unreachable: "unreachable",
  failed: "failed",
};
const liveBody = (id: string) =>
  state === "loading"
    ? new Promise<never>(() => undefined)
    : Promise.resolve(
        state && REFUSED[state]
          ? { kind: "refused" as const, reason: REFUSED[state] }
          : { kind: "loaded" as const, text: LETTERS[id]?.text ?? "", html: null },
      );

const words: Messages = fillOver(
  {
    ...FRAME_WORDS.en,
    ...(sharedEn as Messages),
    ...(ohboxEn as Messages),
    ...(screenerEn as Messages),
    ...(trashEn as Messages),
    ...(doorsEn as Messages),
    ...(tagsEn as Messages),
    ...(readerEn as Messages),
    ...(settingsEn as Messages),
    ...(generalEn as Messages),
  },
  lang === "de"
    ? {
        ...FRAME_WORDS.de,
        ...(sharedDe as Messages),
        ...(ohboxDe as Messages),
        ...(screenerDe as Messages),
        ...(trashDe as Messages),
        ...(doorsDe as Messages),
        ...(tagsDe as Messages),
        ...(readerDe as Messages),
        ...(settingsDe as Messages),
        ...(generalDe as Messages),
      }
    : {},
);

const entry = (
  id: string,
  label: string,
  icon: RailModel["groups"][number]["entries"][number]["icon"],
  count?: string,
) => ({ id, kind: "place" as const, label, icon, count, onPress: () => undefined });
const RAIL: RailModel = {
  groups: [
    {
      id: "main",
      entries: [
        entry("ohbox", "Ohbox", "ohbox", "5"),
        entry("news", "News", "news", "5"),
        entry("receipts", "Receipts", "receipts", "2"),
      ],
    },
    { id: "screener", entries: [entry("screener", "Screener", "screener", "6")] },
    {
      id: "later",
      entries: [
        entry("later", "Answer Later", "later", "2"),
        entry("parked", "Parked", "parked", "1"),
        entry("resurface", "Resurface", "resurface", "1"),
      ],
    },
    {
      id: "tags",
      entries: [{ id: "tags", kind: "fold", label: "Tags", expanded: false, onPress: () => undefined }],
    },
    {
      id: "more",
      entries: [
        entry("history", "History", "history"),
        entry("search", "Search", "search"),
        entry("drafts", "Drafts", "drafts", "1"),
        entry("settings", "Settings", "settings"),
      ],
    },
  ],
  write: { label: "Write", onPress: () => undefined },
  account: {
    name: "Mila Brunner",
    address: "mila@lichtgrat.example",
    note: "2 mailboxes",
    title: "Account",
    onPress: () => undefined,
  },
  pull: { label: "Pull new mail", busy: false, onPress: () => undefined },
};

/** The stand-in list: the reference's "Reading" catalogue, drawn from the kit's rows. */
function List({ route }: PaneProps) {
  useRailModel(RAIL);
  return (
    <div className="st-pane">
      <ListHead title="Reading" />
      {GROUPS.map((g) => (
        <section key={g.title}>
          <GroupHeading count={String(g.ids.length)}>{g.title}</GroupHeading>
          <Rows>
            {g.ids.map((id) => {
              const p = LETTERS[id]!;
              return (
                <Row
                  key={id}
                  who={p.from}
                  address={p.address}
                  people={[{ name: p.from, address: p.address }]}
                  subject={p.subject}
                  preview={p.text}
                  when={p.at.slice(11)}
                  file={p.files ? "Has an attachment" : undefined}
                  open={route.open === id}
                />
              );
            })}
          </Rows>
        </section>
      ))}
    </div>
  );
}

/* The shell's picture door where the requests' case asks for it: each letter's pictures under its own id, on the
   page's own origin, as the web's proxy is. Elsewhere none: the reference's letters carry no pictures here. */
const accepted = new Set<string>();
let refreshPictures = () => {};
const pictures: PictureSeam | "none" =
  hostile || rendering
    ? {
        proxyFor: (id) => (url) =>
          q.has("refuseMap") && url.endsWith("/map.png")
            ? ""
            : `${location.origin}/img?mid=${encodeURIComponent(id)}&u=${encodeURIComponent(url)}`,
        consented: (id) => accepted.has(id),
        consent: (id) => {
          accepted.add(id);
          refreshPictures();
        },
        auto: hostile,
        loadPixels: q.has("allowPixels"),
        resolvedFor: () => new Map(),
        needRemote: () => undefined,
      }
    : "none";
/** `replying`: a reply to the opened letter stands at the column's foot; `window.replyStands(false)` closes it. */
let replyStands = true;
const replyWatchers = new Set<() => void>();
const useReplyStands = () =>
  useSyncExternalStore(
    (told) => (replyWatchers.add(told), () => replyWatchers.delete(told)),
    () => replyStands,
  );
if (q.has("replying"))
  Object.assign(window, {
    replyStands: (stands: boolean) => {
      replyStands = stands;
      for (const told of replyWatchers) told();
    },
  });
const replying: ReaderReply = {
  Sheet: () =>
    useReplyStands() ? (
      <div className="oh-composer" style={{ height: 160 }}>
        A reply being written.
      </div>
    ) : null,
  useOpen: () => () => undefined,
  useTarget: () => (useReplyStands() ? open : null),
  useVerbs: () => null,
};
const reader = readerEntryFrom(function useReaderParts() {
  const [, refresh] = useState(0);
  refreshPictures = () => refresh((n) => n + 1);
  return {
    body: letterBody,
    files,
    pictures,
    look: () => undefined,
    sentCopy: "none",
    reply: q.has("replying") ? replying : "none",
    invitation: q.has("invitation") ? () => <button type="button">Show in calendar</button> : "none",
  };
});
const place: PlaceEntry = {
  id: "ohbox",
  body: "reading",
  rail: { group: "main", icon: "ohbox", label: "title" },
  panes: { kind: "columns", List, Reading: "reader" },
};

function ReaderSearch({ children }: { children: ReactNode }) {
  const { host, route, commands } = useFrame();
  const t = useText("search");
  const [query, setQuery] = useState("");
  const boxRef = useRef<HTMLInputElement>(null);
  const scrollerRef = useRef<HTMLElement>(null);
  const model = useSearchList({
    engine: host.engine,
    scope: host.session.scope,
    query,
    onQuery: setQuery,
    onOpen: ({ message }, words, entered) => commands.go({ ...route, open: message.id, words }, { entered }),
    openId: route.open,
    onExit: "none",
    boxRef,
    scrollerRef,
    t,
    searchBy: "words",
  });
  useZoneNav(useText("shortcuts"));
  return (
    <SearchAbove
      model={model}
      blank={searchBlank(model, t)}
      beside={{
        words: {
          name: (message) => message.from.name,
          address: (message) => message.from.address,
          stamp: () => "",
          place: () => "Ohbox",
          placeOfFolder: (folder) => folder,
        },
        junk: NONE,
        junkReadable: false,
        keysShown: true,
        people: NONE,
        events: NONE,
        go: { address: () => {} },
      }}
    >
      {children}
    </SearchAbove>
  );
}
const search: PlaceEntry = {
  id: "search",
  body: "search",
  rail: null,
  panes: { kind: "columns", List: SearchList, Reading: "reader", Above: ReaderSearch, keepsOpen: true },
};

const preferences = q.get("preferences") === "1";
function General() {
  return (
    <ThemeProvider defaultPreference="light" storageKey={null}>
      <ConsentContext.Provider value={{} as ConsentRow}>
        <BrowserGeneralPane
          language={null}
          textSize={{ read: () => 100, set: () => undefined, choices: [100] }}
        />
      </ConsentContext.Provider>
    </ThemeProvider>
  );
}
const settings: PlaceEntry = preferences
  ? { id: "settings", body: "settings", rail: null, panes: { kind: "wide", Wide: General } }
  : { ...place, id: "settings" };

const look = {
  face: q.get("face") === "mono" ? "mono" : "paper",
  scheme: q.get("scheme") === "dark" ? "dark" : "light",
} as const;
document.documentElement.setAttribute("data-face", look.face);
document.documentElement.setAttribute("data-theme", look.scheme);
const openingFragment = searching
  ? "#/search"
  : preferences
    ? "#/settings"
    : open
      ? `#/ohbox/m/${open}`
      : "#/ohbox";
const history = q.has("history");
if (history && !location.hash) window.history.replaceState(null, "", openingFragment);
const { host } = fakeHost({
  engine: mail.engine,
  service: "managed",
  scope: q.has("otherAccount") ? "other" : "mila",
  /* Trash and Settings stand so the gone letter and the emptied one offer their way there; never opened here. */
  places: { ohbox: place, search, trash: { ...place, id: "trash" }, settings },
  reader,
  /* The way back to a live session stands, so an ended one offers Sign in. */
  recover: () => undefined,
  wires: { liveBody },
  /* Two mailboxes, as the reference's account has: each letter's head names the one it is in. */
  mailboxes: async () => [
    {
      id: "mb-mila",
      address: "mila@lichtgrat.example",
      addressIsOwn: true,
      status: "active",
      organizerRole: "organizer",
    },
    {
      id: "mb-studio",
      address: "studio@lichtgrat.example",
      displayName: "Studio",
      addressIsOwn: true,
      /* `state=removed`: ohmail no longer reads the mailbox the emptied letter is in. */
      status: state === "removed" ? "disabled" : "connected",
      organizerRole: "organizer",
    },
  ],
  window: q.has("viewport")
    ? browserWindowFacts(window)
    : fakeWindow({ ...room, ...size, posture: "flat", reducedMotion: q.get("motion") !== "full" }),
  address: history ? fragmentAddress(window) : fakeAddress(openingFragment),
  appearance: fakeAppearance(look),
});

createRoot(document.getElementById("root")!).render(
  <TextProvider
    locale={lang}
    messages={searching ? { ...words, ...(lang === "de" ? searchDe : searchEn) } : words}
    timeZone="Europe/Zurich"
  >
    <PresentedMirrorContext.Provider value={mail.engine.read()}>
      <Frame host={host} />
    </PresentedMirrorContext.Provider>
  </TextProvider>,
);
