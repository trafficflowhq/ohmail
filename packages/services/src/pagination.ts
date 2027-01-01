import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { Dialect } from "@trafficflow/db/dialect";
import { ServiceError } from "./errors.js";

/**
 * Opaque list cursors, independent of the sync sequence. Each route accepts its own
 * shape. Trash and workflow runs add the database clock's sub-millisecond remainder
 * to the usual millisecond and id pair.
 */
export function encodeListCursor(id: string): string {
  return Buffer.from(id, "utf8").toString("base64url");
}

/**
 * The longest a list cursor may be on the wire.
 *
 * Even a signed 17-character timestamp, colon, uuid and four characters for the
 * microsecond suffix fit in 78 base64url characters. Check the bound before decoding.
 */
export const LIST_CURSOR_MAX_CHARS = 96;

/**
 * THE TWO SHAPES A LIST CURSOR DECODES TO. A bare-uuid-only grammar 400s the second page of the
 * four (date, id) routes; ONE grammar accepting both is the opposite mistake — a keyset cursor
 * sent to `/contacts` binds `"1712…:<uuid>"` against a uuid column, the 22P02 this validator
 * exists to stop. So: TWO decoders, no shared grammar — `decodeListCursor` takes the bare id and
 * refuses the tuple, `decodeKeysetCursor` the reverse; each route family calls the one that
 * issued its cursors. The timestamp may be NEGATIVE (`messages.date` is the sender's own header;
 * pre-1970 mail encodes `-<millis>:<uuid>`) and up to SIXTEEN digits (`Date: Fri, 1 Jan 50000 …`
 * parses and stores). The digit ceiling is `Date`'s own range: signed millis through ±8.64e15.
 */
const CURSOR_UUID = new RegExp("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", "i");
const CURSOR_KEYSET = new RegExp(
  "^(-?\\d{1,16}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$", "i",
);
/**
 * THE THIRD SHAPE: a keyset whose SORT KEY IS NULL — `null:<uuid>`. `messages.date` is nullable,
 * so the (date, id) walk has a position the numeric tuple cannot express. Encoding it as epoch
 * `0` is a DIFFERENT position: the list orders `date desc nulls last`, so a null row sorts AFTER
 * every dated one while epoch 0 sorts among the 1970 mail — the page after an undated row asked
 * for pre-1970 rows and the undated tail was unreachable. Spelled `null` because cursors are
 * decoded by hand when a page misbehaves; 4 + 1 + 36 = 41 chars, inside `LIST_CURSOR_MAX_CHARS`.
 * `decodeKeysetCursor` still REFUSES it: `listTrackerEvents` and `listRuns` page on `notNull`
 * columns, and accepting it there would build `is null` predicates that match nothing.
 */
const CURSOR_NULL_KEYSET = new RegExp(
  "^null:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$", "i",
);

/**
 * THE RANGE THE SINK ACCEPTS, not the range the producer can emit. A digit count admits
 * `9999999999999999`, which is not a time and reaches `timestamptz` as an out-of-range cast — so
 * the grammar checks the NUMBER, against the COLUMN's range. `Date#getTime()` spans ±8.64e15 ms;
 * `timestamptz` spans 4713 BC to 294276 AD. The upper end of `Date`'s range is inside the
 * column's, so `MAX_EPOCH_MS` is safe as written — the lower end is not:
 * `-8640000000000000:<uuid>` passed a `Date`-derived check and reached PostgreSQL as a pre-4713
 * BC timestamp, a 500 for a bad query string. "What can this value be" is not the question —
 * "what will accept it" is.
 */
const MAX_EPOCH_MS = 8_640_000_000_000_000;
/** PostgreSQL's `timestamptz` floor, 4713-01-01 BC, in milliseconds from the epoch. */
const MIN_EPOCH_MS = -210_866_803_200_000;

/**
 * Decode an opaque list cursor, or refuse it. Node's base64 decoder never throws — it discards
 * what it cannot read — so a bare decode turned `?cursor=eA` into `"x"`, bound against a `uuid`
 * column: 22P02, a 500 for a plainly bad query string, on every keyset-paginated route. Same
 * defect `MessageService.getBodies` refuses for its `ids` and `SearchService` for its date
 * filters, in the one place they share. The LENGTH is checked before the decode — an unbounded
 * cursor is an unbounded decode. The shape here is the bare id; `decodeKeysetCursor` has the
 * other. A 400, not a 410: a malformed cursor is a bad request, and "your page moved on" would
 * send a client looping.
 */
/** Wire length and base64url decode, shared by both decoders. The SHAPE is each decoder's own. */
function decodedOr400(cursor: string): string {
  if (cursor.length > LIST_CURSOR_MAX_CHARS) {
    throw new ServiceError("validation_failed", 400, "invalid cursor");
  }
  return Buffer.from(cursor, "base64url").toString("utf8");
}

const invalidCursor = (): never => {
  throw new ServiceError("validation_failed", 400, "invalid cursor");
};

/**
 * A BARE-ID cursor: the last entity id, for a route ordered by `id`.
 *
 * It refuses the keyset form deliberately. One grammar that accepted both made each shape valid
 * on the wrong route family — `GET /contacts?cursor=<tuple>` decoded to `"1712…:<uuid>"` and bound
 * THAT against a uuid column, which is the 22P02 this validator exists to stop, reintroduced by
 * the validator being too generous. A cursor is only ever handed out by one route family and only
 * ever meaningful there.
 */
export function decodeListCursor(cursor: string): string {
  const decoded = decodedOr400(cursor);
  if (!CURSOR_UUID.test(decoded)) invalidCursor();
  return decoded;
}

/**
 * A KEYSET cursor: `(millis, id)` for a route ordered by (date, id).
 *
 * The timestamp is checked against `Date`'s own range rather than a digit count — see
 * {@link MAX_EPOCH_MS} — because the value is cast to `timestamptz` and a sixteen-digit number
 * that is not a time raises 22007 rather than paging.
 */
export function decodeKeysetCursor(cursor: string): { millis: number; id: string } {
  return keysetOf(decodedOr400(cursor));
}

function keysetOf(decoded: string): { millis: number; id: string } {
  const m = CURSOR_KEYSET.exec(decoded);
  if (!m) invalidCursor();
  const millis = Number(m![1]);
  if (!Number.isFinite(millis) || millis > MAX_EPOCH_MS || millis < MIN_EPOCH_MS) invalidCursor();
  return { millis, id: m![2]! };
}

/** Database timestamps can fall between milliseconds. Keep the indexed order intact. */
export function encodeClockCursor(at: Date, id: string, micros: number): string {
  return encodeListCursor(`${at.getTime()}:${id}:${micros}`);
}

export function belowClockCursor(
  d: Dialect, cursor: string, accountId: string,
  table: SQLWrapper & { accountId: SQLWrapper }, time: SQLWrapper, id: SQLWrapper,
): SQL {
  const parts = decodedOr400(cursor).split(":");
  const extra = parts.length === 3 ? parts.pop() : undefined;
  if (extra !== undefined && !/^\d{1,3}$/.test(extra)) invalidCursor();
  const pos = keysetOf(parts.join(":"));
  const at = new Date(pos.millis);
  if (d.name === "sqlite") return d.keysetBelow(sql`${time}`, sql`${id}`, at, pos.id);

  const rowId = d.castUuid(pos.id);
  const below = (stamp: SQL) => sql`(${time}, ${id}) < (${stamp}, ${rowId})`;
  if (extra !== undefined) return below(d.ts(at, Number(extra)));

  // Recover the old cursor's position by id. If it moved or vanished, replay that
  // millisecond only. The list drops repeated ids. Exclude the next tick for every id.
  const end = sql`(${d.ts(at)} + ${d.interval(1)})`;
  const stamp = sql`coalesce((
    select ${time} from ${table}
    where ${table.accountId} = ${accountId} and ${id} = ${rowId} and ${d.truncMs(time)} = ${d.ts(at)}
  ), ${end})`;
  return sql`${time} < ${end} and ${below(stamp)}`;
}

/**
 * A NULLABLE keyset cursor: `(millis | null, id)` for a route ordered by `<nullable date> desc
 * nulls last, id desc`. The numeric half is `decodeKeysetCursor`'s exactly; the addition is the
 * `null:` position at `CURSOR_NULL_KEYSET`. Only `MessageService` issues these — only its sort
 * column is nullable. An old-shape cursor encodes an undated row as `0:<uuid>` and still decodes,
 * as the epoch: during a rolling deploy that request answers the undated tail again and skips
 * dated rows back to 1970 — one page, self-healing. Versioning would 400 every in-flight cursor
 * for the deploy's length, and `0` is a legitimate `Date:` value, so no sentinel. Cursors are
 * ephemeral; no migration to write.
 */
export function decodeNullableKeysetCursor(cursor: string): { millis: number | null; id: string } {
  const decoded = decodedOr400(cursor);
  const n = CURSOR_NULL_KEYSET.exec(decoded);
  if (n) return { millis: null, id: n[1]! };
  const m = CURSOR_KEYSET.exec(decoded);
  if (!m) invalidCursor();
  const millis = Number(m![1]);
  if (!Number.isFinite(millis) || millis > MAX_EPOCH_MS || millis < MIN_EPOCH_MS) invalidCursor();
  return { millis, id: m![2]! };
}

/** Mint a {@link decodeNullableKeysetCursor} cursor. `null` is a POSITION, not a missing value. */
export function encodeNullableKeysetCursor(millis: number | null, id: string): string {
  return encodeListCursor(`${millis === null ? "null" : millis}:${id}`);
}

const CURSOR_RETURN_KEYSET = new RegExp(
  "^(null|-?\\d{1,16}):(-?\\d{1,16}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$", "i",
);
const epochOr400 = (raw: string): number => {
  const n = Number(raw);
  return Number.isFinite(n) && n <= MAX_EPOCH_MS && n >= MIN_EPOCH_MS ? n : invalidCursor();
};

/**
 * The Resurface pile's keyset: `(return | null, arrival, id)` for a list ordered by return time
 * soonest first (none last), then arrival newest first, then id. Only that route issues it, and it
 * refuses every two-part shape, as the two-part decoders refuse it.
 */
export function decodeReturnKeysetCursor(cursor: string): { returnAt: number | null; at: number; id: string } {
  const m = CURSOR_RETURN_KEYSET.exec(decodedOr400(cursor));
  if (!m) invalidCursor();
  return { returnAt: m![1] === "null" ? null : epochOr400(m![1]!), at: epochOr400(m![2]!), id: m![3]! };
}

/** Mint a {@link decodeReturnKeysetCursor} cursor. */
export function encodeReturnKeysetCursor(returnAt: number | null, at: number, id: string): string {
  return encodeListCursor(`${returnAt === null ? "null" : returnAt}:${at}:${id}`);
}

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;

/**
 * The page ceiling, TOTAL over every double the wire can carry. Callers reach this from
 * `Number(url.searchParams.get("limit"))`. `?limit=abc` ⇒ NaN: `??` does not fire, min/max stay
 * NaN, and drizzle-orm omits the `limit` clause for a falsy value — verified on drizzle 0.36.4:
 * `.limit(NaN).toSQL()` has no limit, `.limit(200)` has `limit $1`; `-1e999` is the same shape.
 * `?limit=1.5` or `1e999` reach Postgres as bad bigint params, a 500. The unbounded arm matters
 * most: `rows.slice(0, NaN)` is EMPTY, so the whole table is fetched for a page of nothing —
 * `getBodies`' `BODIES_BYTE_BUDGET` is consulted inside that empty loop. Anything not a finite
 * number gets the DEFAULT; a finite one is floored into `[1, max]`.
 */
export function clampPageLimit(limit: number | undefined, fallback: number, max: number): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.min(Math.max(1, Math.floor(limit)), max);
}

export function clampLimit(limit: number | undefined): number {
  return clampPageLimit(limit, DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT);
}
