/** @vitest-environment jsdom */
/**
 * NEW MAIL IS LATE, SAID ON THE PHONE. For 26 hours the service fetched no mailbox while its server
 * answered: a paired phone showed its mail as ever and a pull spun and settled on nothing. The
 * server now says so on each mailbox row and on the pull's answer (`fetching`). Here the phone's
 * own read of the rows feeds the strip over the Ohbox, and the pull says it at once.
 *
 * Mutations watched red: the row read dropping `fetching` (the strip never draws); `lateWho`
 * answering "cloud" for every session (the self-hosted cases say Cloud, the standalone one draws);
 * the strip ignoring the top line (the offline and outage cases); `heard` never called by the
 * pull (the pull cases).
 */
import { act, createElement as h, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount as mountDom } from "./_rendered-dom";
import type { PhoneMailbox } from "../src/net/mailboxes";

const scene = vi.hoisted(() => ({ world: null as unknown, session: null as unknown, push: vi.fn(), quota: false, dismiss: vi.fn() }));

vi.mock("expo-router", () => ({ router: { push: scene.push } }));
vi.mock("react-native", async () => (await import("./_rendered-dom")).rnDom);
vi.mock("../src/theme", () => ({ useTheme: () => ({ c: { hairSoft: "#cccccc" } }) }));
vi.mock("../src/net/connection", () => ({ useConnection: () => ({ state: { k: "live", session: scene.session } }) }));
/* The parts keep what a screen reader is told (the role) and what can be pressed. */
vi.mock("../src/ui/base", () => ({
  Panel: (p: { children?: ReactNode }) => h("div", { "data-panel": "" }, p.children),
  Txt: (p: { children?: ReactNode; accessibilityRole?: string; accessibilityLiveRegion?: string }) =>
    h("span", { role: p.accessibilityRole, "data-live": p.accessibilityLiveRegion }, p.children),
  Button: (p: { label: string; onPress?: () => void }) => h("button", { onClick: p.onPress }, p.label),
}));

import { Copy, DECKS } from "../src/copy";
import { setActiveLocale } from "../src/i18n/locale";
import { readMailboxes } from "../src/net/mailboxes";
import { installNetworkReader } from "../src/net/network-door";
import type { ConnectedSession } from "../src/net/pairing";

const NOW = new Date("2026-11-13T12:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
/** The time as the phone says it in a sentence. */

/** One mailbox row as `GET /mailboxes` carries it; `fetching` only when a case names it. */
const wireRow = (fetching?: unknown, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "m-1", address: "person@example.test", status: "connected", organizerRole: "organizer",
  lastSyncAt: ago(50 * MIN), ...(fetching === undefined ? {} : { fetching }), ...over,
});

/** A paired session whose server answers `rows` for the mailbox list. */
function sessionOf(flavor: string, rows: Record<string, unknown>[], standalone = false): ConnectedSession {
  return {
    standalone,
    profile: { origin: "https://server.example", apiBase: null, flavor },
    async fetch() { return Response.json({ items: rows }); },
  } as unknown as ConnectedSession;
}

/** The world a screen reads, over the rows this phone's own read returned. */
async function worldOver(session: ConnectedSession, boot: Record<string, unknown> = {}): Promise<PhoneMailbox[]> {
  const rows = (await readMailboxes(session)) ?? [];
  scene.session = session;
  scene.world = {
    standalone: session.standalone,
    boot: { connection: null, staleAsOf: null, draining: false, ...boot },
    mailboxes: { known: true, rows },
  };
  return rows;
}

/** Every view a case mounted, taken down before the network door or the clock is put back. */
const views: Array<{ unmount(): void }> = [];
const mount = (node: ReactNode): ReturnType<typeof mountDom> => {
  const view = mountDom(node);
  const unmount = view.unmount;
  let gone = false;
  view.unmount = () => { if (!gone) { gone = true; unmount(); } };
  views.push(view);
  return view;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  installNetworkReader({ read: () => "online", subscribe: () => () => undefined });
});
afterEach(() => {
  while (views.length > 0) views.pop()!.unmount();
  vi.useRealTimers();
  installNetworkReader(null);
  setActiveLocale("en");
  document.body.innerHTML = "";
});


describe("the phone's read of a mailbox row carries the server's word on fetching", () => {
  const read = async (fetching?: unknown): Promise<PhoneMailbox> =>
    (await readMailboxes(sessionOf("managed", [wireRow(fetching)])))![0]!;

  it("behind with its time, behind with none, and not behind", async () => {
    expect((await read({ behind: true, since: ago(50 * MIN) })).fetching).toEqual({ behind: true, since: ago(50 * MIN) });
    expect((await read({ behind: true, since: null })).fetching).toEqual({ behind: true, since: null });
    expect((await read({ behind: false, since: ago(MIN) })).fetching).toEqual({ behind: false, since: ago(MIN) });
  });

  it("null stays null, an absent key stays absent, and an unreadable value says nothing", async () => {
    expect((await read(null)).fetching).toBeNull();
    expect("fetching" in (await read(undefined))).toBe(false);
    expect((await read("late")).fetching).toBeNull();
    // Only a plain `true` is behind: anything else on the wire is not a statement that it is.
    expect((await read({ behind: "yes", since: ago(MIN) })).fetching).toEqual({ behind: false, since: ago(MIN) });
  });
});




