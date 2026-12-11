/**
 * ACTION on this device (Needs action in code): a letter in News, Receipts or Screened out that the check
 * lifted (`needsAction` on its record) stands in the place Action, and only while it stays where it was
 * lifted from: moved anywhere else (To Ohbox, Trash, Spam, archived, filed) it leaves Action here at once,
 * before the server's record says so. A press that sends it back (Not action, Move to its own place, an
 * exclusion, Off) settles it here at once too, against the lift as it was opened (`openedAt`): the record that
 * follows carries no lift, and a lift opened again since (an Undo on another device) carries a new stamp and
 * stands here again. Done is no such press: a Done letter stays in Action, read, under Earlier.
 */
import type { EngineMessage } from "@ohmail/wire";
import type { EntityReader } from "./store.js";
import { VIEW_OF_FOLDER } from "./types.js";

type LiftFacts = Pick<EngineMessage, "needsAction" | "folder">;

/** The places the check reads, as views: a lift that never knew its place stands in one. Never Spam. */
const LIFT_VIEWS = new Set(["reads", "receipts", "screened"]);

/** Where a letter in Action came from, as a view: News, Receipts or Screened out. */
export type ActionOrigin = "reads" | "receipts" | "screened";

/** The place a lifted letter was lifted from (its origin), as a view; null when it is none of the three. */
export function actionOriginOf(m: Pick<EngineMessage, "needsAction" | "folder">): ActionOrigin | null {
  const place = m.needsAction?.place;
  const view = viewOf(place === undefined || place === "" ? m.folder : place);
  return view !== undefined && LIFT_VIEWS.has(view) ? (view as ActionOrigin) : null;
}

const viewOf = (folder: string | undefined): string | undefined =>
  folder === undefined ? undefined : (VIEW_OF_FOLDER as Record<string, string | undefined>)[folder];

/** Whether the letter still stands where it was lifted from. */
function standsInPlace(m: LiftFacts): boolean {
  const here = viewOf(m.folder);
  const place = m.needsAction?.place;
  if (place === undefined || place === "") return here !== undefined && LIFT_VIEWS.has(here);
  return m.folder === place || (here !== undefined && here === viewOf(place));
}

/** Which opening of a letter's lift this is: its `openedAt`, "" for a record that carries none. */
export function liftStamp(m: Pick<EngineMessage, "needsAction">): string {
  return m.needsAction?.openedAt ?? "";
}

/** The letter carries an open lift, and still stands where it was lifted from. */
export function isLifted(m: LiftFacts): boolean {
  return m.needsAction !== undefined && m.needsAction !== null && standsInPlace(m);
}

/**
 * THE READER WITH THIS DEVICE'S VIEW OF EVERY LIFT: a letter settled here (that same opening of its
 * lift: `settled` maps the id to the `openedAt` it was settled against, "" for none), or moved from
 * where it was lifted, reads without its lift. Rows that carry none come back by identity, a list with nothing to
 * take off comes back as it was, and the version is the inner reader's (a settle moves the overlay
 * revision that reader already counts; a move is a record change it counts too).
 */
export function withSettledLifts(inner: EntityReader, settled: ReadonlyMap<string, string>): EntityReader {
  const loses = (v: unknown): boolean => {
    const m = v as EngineMessage | undefined;
    if (!m || m.needsAction === undefined || m.needsAction === null) return false;
    return settled.get(m.id) === liftStamp(m) || !standsInPlace(m);
  };
  const strip = <T>(v: T): T => {
    if (!loses(v)) return v;
    const { needsAction: _lift, ...rest } = v as unknown as EngineMessage;
    return rest as unknown as T;
  };
  return {
    version: () => inner.version(),
    stampOf: (type) => inner.stampOf(type),
    stampExcept: (ignore) => inner.stampExcept(ignore),
    get<T = unknown>(type: string, id: string): T | undefined {
      const v = inner.get<T>(type, id);
      return type !== "message" || v === undefined ? v : strip(v);
    },
    list<T = unknown>(type: string): T[] {
      const rows = inner.list<T>(type);
      return type !== "message" || !rows.some(loses) ? rows : rows.map(strip);
    },
    entries<T = unknown>(type: string): Array<{ id: string; entity: T; seq: number }> {
      const rows = inner.entries<T>(type);
      if (type !== "message" || !rows.some((r) => loses(r.entity))) return rows;
      return rows.map((r) => {
        const entity = strip(r.entity);
        return entity === r.entity ? r : { ...r, entity };
      });
    },
  };
}
