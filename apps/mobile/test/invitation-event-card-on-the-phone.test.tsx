/** @vitest-environment jsdom */
/**
 * A MEETING INVITATION SHOWS ITS EVENT ONCE ON THE PHONE, AT THE TOP OF THE MESSAGE (owner report
 * 2026-10-22). The phone drew no card at all: nothing asked for the calendar parts, and nothing
 * drew them. Opening a message now asks its calendar parts inside the engine's budget, the row and
 * each conversation member carry their events once each, and the reader redraws when the texts
 * land, which is an engine notification that moves no stamp the world derives from.
 */
import type { EngineMessage } from "@ohmail/wire";
import { createElement as h, type ReactNode } from "react";
import { act } from "react";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryMirrorStore, MutationRejectedError, OhmailEngine, type EngineAdapter, type SyncChange } from "@ohmail/client-engine";
import { mount } from "./_rendered-dom";
import { APPLE, EXCHANGE_ICAL, GOOGLE, HOSTILE_DURATION, TWO_EVENTS, type InviteShape } from "../../../packages/core/test/fixtures/invite-shapes";

vi.mock("react-native", async () => ({
  ...(await import("./_rendered-dom")).rnDom,
  AppState: { addEventListener: () => ({ remove: () => {} }), currentState: "active" },
}));
const conn = vi.hoisted(() => ({ engine: null as unknown }));
vi.mock("../src/net/connection", () => ({
  useConnection: () => ({ state: { k: "live", session: { engine: conn.engine } } }),
}));
vi.mock("../src/ui/base", async () => {
  const { rnDom } = await import("./_rendered-dom");
  return { Txt: rnDom.Text };
});
vi.mock("../src/theme", () => ({
  useTheme: () => ({
    c: new Proxy({}, { get: () => "#000" }),
    radius: { rowDense: 14, item: 10 },
    type: new Proxy({}, { get: () => ({}) }),
    lift: () => ({}),
    textCap: 2,
    textKey: 1,
  }),
}));

const { ErrorBoundary } = await import("../src/ui/error-boundary");
const { setActiveLocale, resetLocaleRegisterForTests } = await import("../src/i18n/locale");
const { EN } = await import("../src/copy.en");
const { DE } = await import("../src/copy.de");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOW = new Date("2026-10-22T09:00:00.000Z");
const view = { now: NOW, zone: "UTC" };

const idOf = (shape: InviteShape) => `m-${shape.name}`;
const row = (shape: InviteShape, hour: number): EngineMessage => ({
  id: idOf(shape), accountId: "acct-1", mailboxId: "mb-1", threadId: "th-invite", messageIdHeader: null,
  subject: shape.name, from: { name: "Ada Organizer", address: "ada@example.test" },
  to: [], cc: [], date: `2026-10-22T0${hour}:00:00.000Z`, folder: "INBOX", snippet: shape.text,
  unread: false, hasAttachments: true, attachmentCount: shape.parts.length, sensitivity: {}, triage: null,
  labels: [], remoteContent: "none", updatedAt: "2026-10-22T08:00:00.000Z",
} as unknown as EngineMessage);

async function world(shapes: InviteShape[], opts: { holdBytes?: boolean; down?: () => boolean } = {}) {
  const fetched: string[] = [];
  let release: () => void = () => {};
  const gate = opts.holdBytes ? new Promise<void>((r) => { release = r; }) : Promise.resolve();
  const store = new MemoryMirrorStore();
  await store.load();
  let seq = 0;
  await store.applyChanges([
    ...shapes.map((s, i): SyncChange => ({ type: "message", op: "create", id: idOf(s), seq: ++seq, updatedAt: NOW.toISOString(), entity: row(s, i + 5) })),
    { type: "rule", op: "create", id: "r-ada", seq: ++seq, updatedAt: NOW.toISOString(), entity: {
      id: "r-ada", kind: "sender", match: "ada@example.test", destination: "INBOX", enabled: true, createdAt: NOW.toISOString() } },
  ] as SyncChange[]);
  const adapter: EngineAdapter = {
    sync: async () => ({ changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: store.getCursor(), hasMore: false, serverTime: NOW.toISOString() }),
    mutate: async () => ({ changes: [], seq: null }),
    fetchBody: async (id: string) => ({ text: shapes.find((s) => idOf(s) === id)?.text ?? "", html: null, loadedRemoteContent: false, unsubscribe: "no_header", unsubscribeUrl: null }),
    listAttachments: async (id: string) => {
      if (opts.down?.()) throw new MutationRejectedError("network failure: TypeError: Failed to fetch", { code: "network", retryable: true });
      return (shapes.find((s) => idOf(s) === id)?.parts ?? []).map((p) => ({
        id: p.id, filename: p.filename, contentType: p.contentType, sizeBytes: p.bytes.length, inline: p.inline, contentId: p.contentId, messageId: id,
      }));
    },
    fetchAttachment: async (id: string) => {
      fetched.push(id);
      await gate;
      // Untyped, so the engine keeps the runtime's own Blob (jsdom's has no `text()`).
      return new Response(shapes.flatMap((s) => s.parts).find((p) => p.id === id)!.bytes, {
        headers: { "content-type": "application/octet-stream" },
      }).blob();
    },
  } as never;
  const engine = new OhmailEngine({ store, now: () => NOW, adapter });
  return { engine, fetched, release: () => release() };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

let open: { unmount(): void } | null = null;
afterEach(() => {
  open?.unmount();
  open = null;
  resetLocaleRegisterForTests();
});






describe("the card's words are the web's", () => {
  const web = (locale: string): Record<string, string> => (JSON.parse(fs.readFileSync(
    path.join(HERE, "../../webapp/messages", `${locale}.json`), "utf8",
  )) as { icsEvent: Record<string, string> }).icsEvent;
  const icu = (template: string, values: Record<string, string | number>): string =>
    template
      .replace(/\{count, plural, one \{([^}]*)\} other \{([^}]*)\}\}/, (_m, one: string, other: string) =>
        (values.count === 1 ? one : other).replace("#", String(values.count)))
      .replace(/\{(\w+)\}/g, (_m, k: string) => String(values[k]));

  for (const [deck, locale] of [[EN, "en"], [DE, "de"]] as const) {
    it(`${locale}: every counted and templated line says what the web says`, () => {
      const w = web(locale);
      expect(deck.icsInvited(1)).toBe(icu(w.invited!, { count: 1 }));
      expect(deck.icsInvited(4)).toBe(icu(w.invited!, { count: 4 }));
      expect(deck.icsEveryNDays(3)).toBe(icu(w.everyNDays!, { n: 3 }));
      expect(deck.icsWeeklyOn("Tuesday")).toBe(icu(w.weeklyOn!, { days: "Tuesday" }));
      expect(deck.icsEveryNWeeks(2)).toBe(icu(w.everyNWeeks!, { n: 2 }));
      expect(deck.icsEveryNWeeksOn(2, "Tuesday")).toBe(icu(w.everyNWeeksOn!, { n: 2, days: "Tuesday" }));
      expect(deck.icsEveryNMonths(2)).toBe(icu(w.everyNMonths!, { n: 2 }));
      expect(deck.icsEveryNYears(2)).toBe(icu(w.everyNYears!, { n: 2 }));
    });
  }
});

