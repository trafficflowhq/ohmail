/**
 * The server-profile store — every pairing this phone holds, in the device keystore. A profile
 * is `{origin, flavor, accountId, refreshToken}`, persisted in expo-secure-store (bound in
 * `servers-native.ts`; tests inject a memory KV through the same seam): the refresh token can
 * open a mailbox, and the keystore is readable by this app alone. One small value per profile
 * plus one index — iOS warns past 2 KB per value. Identity is `(origin, accountId)`, the same
 * pair `mirrorOwnerKey` names mirrors with; `add()` requires an already-normalized origin.
 * Re-pairing the same identity updates the row in place (the mid-rotation-kill recovery). All
 * mutations run through one internal chain, so interleaved read-modify-writes cannot lose the index.
 */

import { forgetStoredVerdict } from "./access-verdict";

/**
 * An app-authored failure carries a code, not a sentence. Throws carried English prose, and
 * catchers put `String(err)` inside a translated refusal — a German sentence with an English
 * one wedged into it, arriving through the one door a census cannot watch: a value produced at
 * runtime. The diagnostic rule (`test/copy-census.test.ts`) draws the line: the platform's own
 * words (a keystore `SecurityException`, an SQLite failure, an HTTP status) are quoted
 * verbatim; our failures are enumerable, so they get a code and the deck says them. The
 * message stays English beside the code — it is what a developer reads in a stack trace, and
 * what `String(err)` yields if a caller forgets the mapping.
 */
export type StoreFaultCode =
  | "origin_not_normalized" | "account_id_missing"
  | "pairing_not_recorded" | "pairing_still_held" | "pairing_still_listed" | "no_such_profile"
  | "wipe_queue_full" | "wipe_not_recorded" | "wipe_still_owed"
  | "sign_out_notice_not_recorded"
  | "wake_queue_full" | "wake_not_recorded" | "wake_still_owed"
  | "sign_out_queue_full" | "sign_out_not_recorded" | "sign_out_still_owed"
  | "index_unreadable" | "purge_refused" | "index_not_removed"
  /* The engine's own failures. They used to be bare `Error`s with English messages, and
     `faultDetail` embedded those frozen sentences in German refusals — see `engine/boot.ts`. */
  | "mirror_not_deleted" | "sync_held_pre_identity" | "account_mismatch"
  /* The removal of the mailbox on this phone — its store, its key, and the durable record that
     says the removal started. See {@link ServerProfileStore.markEngineRemoval}. */
  | "engine_removal_not_recorded" | "engine_removal_still_recorded"
  | "engine_store_not_deleted" | "engine_key_not_removed"
  /* The engine's store opened without durable commits — see `holdDurableCommits`. */
  | "engine_store_not_durable"
  /* A statement asked of the engine's store after it was closed — see `expoEngineExecutor`. */
  | "engine_store_closed"
  /* The copy taken before the store crosses into 2.0 — see `engine/store-copy.ts`. */
  | "store_copy_no_room" | "store_copy_failed"
  /* The shell's two stores of a mailbox, taken back with its mirror — see `shell/take-back.ts`. */
  | "shell_keeper_not_deleted" | "shell_view_not_cleared" | "calendar_queue_pending";

export class StoreFault extends Error {
  constructor(readonly code: StoreFaultCode, message: string) {
    super(message);
    this.name = "StoreFault";
  }
}

/** `true` for a failure this app authored, and therefore one the deck has a sentence for. */
export function isStoreFault(err: unknown): err is StoreFault {
  return err instanceof StoreFault;
}

/** The two keystore calls this module needs — expo-secure-store's shape, injectable. */
export interface SecureKV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Encode an account's server and id into one keystore-safe key suffix. */
export function secureOwnerSuffix(owner: string): string {
  return owner.replace(/[^A-Za-z0-9.-]/gu, (ch) => `_${ch.codePointAt(0)!.toString(16)}_`);
}

/** One pairing. `refreshToken: null` = the pairing ended (a refusal); re-pair to fill it. */
export interface ServerProfile {
  id: string;
  /** Normalized: lower-case scheme+host, no trailing slash — `normalizeOrigin`'s output. */
  origin: string;
  /** What `GET /hello` said this server is: "selfhost", "desktop-host", "managed", "local". */
  flavor: string;
  /** The server-verified account this pairing opens — half of the mirror's owner key. */
  accountId: string;
  /** The name shown in the server's Devices list, when the server provides it. */
  deviceLabel?: string;
  deviceId?: string;
  /**
   * `null` has two meanings and the origin tells them apart; both are states, neither an
   * error. On a paired origin: the pairing ended — a refusal cleared it, one scan re-pairs.
   * On the standalone origin (`LOCAL_ENGINE_ORIGIN`): there was never a token to hold — the
   * engine in this process mints its own bearer per launch, and the credential a relaunch
   * needs is the password the engine sealed for itself, not anything in this store. A reader
   * that treats the second as the first sends somebody to the QR scanner for a mailbox on the
   * phone they are holding, which is what `app/servers.tsx` reads the origin for.
   */
  refreshToken: string | null;
  /**
   * The name this phone gave the refresh attempt it last SUBMITTED, or `null` — nothing is in
   * flight and nothing is owed a retry. Written before the request goes out and cleared by the
   * adoption that answers it, so the only way to find one standing is a rotation whose response
   * never arrived (a dropped answer, or a kill between submit and adopt). The retry repeats it,
   * and that is the whole of how the server tells a retry from a replay — see
   * {@link import('../net/bearer').BearerManagerRN.rotate}. Not a credential: alone it names no
   * row and opens nothing, and it is never logged. Absent in every row written before this field.
   */
  refreshAttempt: string | null;
  /**
   * Where the `/sync` family lives on this server — the origin itself, or `<origin>/api`.
   * Measured at pairing time ({@link import('../net/server-base').resolveApiBase}) rather than
   * derived, because a QR carries no door; a self-host stack serves the API behind `/api`, so
   * a pairing to one used to succeed and then mirror nothing for ever. `null` ⇒ the origin:
   * every profile stored before this field existed is on a door whose API is at its root, so
   * reading absence as the origin is what those installs already do. Not part of the profile's
   * identity — the same account on the same server is the same mailbox whichever path its API
   * answers on, and a re-measured base must not fork the mirror and re-download the mailbox.
   */
  apiBase: string | null;
  /**
   * The door's key, base64url `SHA-256(SubjectPublicKeyInfo)` — for a desktop host on the
   * local network, whose self-signed certificate no authority vouches for and whose trust came
   * from the pairing ceremony. `null` for every origin the platform can verify on its own —
   * not a missing pin but an absent need for one. Persisted with the profile because it must
   * be re-installed on every launch, before the first request: a pin held only in memory would
   * work for the pairing and fail on the next cold start, the worst shape this could have.
   */
  pin: string | null;
}

/** The persisted index — which profiles exist, which one the app boots, and what is owed. */
interface Index {
  active: string | null;
  ids: string[];
  /**
   * Forgets that are owed — the durable half of "forget", naming both stores. A forget removes
   * a credential from the keystore and mail from a SQLite file; a kill between them used to
   * leave the mail behind for ever, the profile naming the mirror already gone. So the intent
   * is written before either store is touched, cleared once the deletion reads back. Each
   * entry carries the profile id as well as the mirror key: with only an owner key, a kill
   * before `remove(profileId)` left the profile active, and the next launch deleted the
   * mirror, cleared the debt, then reconnected and drained the mailbox back. An empty `id`
   * means "mail only". Bounded ({@link MAX_PENDING_WIPES}); overflow refuses, never evicts.
   */
  wipes?: PendingWipe[];
}

/** One owed forget: the credential to remove, and the mirror to delete. See {@link Index.wipes}. */
export interface PendingWipe {
  /** The profile row still to be removed, or "" when there is none left to remove. */
  id: string;
  /** `mirrorOwnerKey(origin, accountId)` — the database to delete and read back. */
  owner: string;
  /** The server confirmed account erasure. Ordinary Forget never sets this. */
  erased?: true;
}

const PREFIX = "ohmail.servers.v1";

/**
 * See {@link Index.wipes}: the index is one small keystore value and must stay one — iOS warns
 * past 2 KB per value, which is why profiles are one key each rather than a blob.
 *
 * Twelve rather than sixteen, and the number is measured rather than chosen: `servers.test.ts`
 * fills the queue beside several profiles and asserts the whole index value stays under 2 KB.
 * Reaching it at all means twelve forgets in a row whose mail could not be deleted, which is a
 * device problem, not a usage pattern — and it is REFUSED out loud rather than absorbed.
 */
const MAX_PENDING_WIPES = 12;

/** What {@link ServerProfileStore.markPendingWipe} throws when the queue is full. See above. */
export const WIPE_QUEUE_FULL =
  "this phone already has more unfinished deletions than it can record";

/**
 * One wake row this phone owes a server — the durable half of "stop waking me for that
 * account". A registration is a row on the server, and taking it down can be refused. Two
 * paths hit that: a profile switch (the outgoing server's row must go before the next one is
 * made — one distributor endpoint is shared across profiles), and a registration superseded
 * mid-flight. Both used to fire the delete and discard id and verdict, so a refusal left a
 * row nothing could ever name again, dialling an endpoint still live and never producing the
 * 404/410 the server prunes on. Its own keystore value rather than an index field: iOS warns
 * past 2 KB, and these entries must never make an unrelated index write fail.
 */
export interface PendingWakeDrop {
  /** Whose credential can retry it — the row is deleted on that profile's own server. */
  profileId: string;
  /** The server's id for the registration. */
  subscriptionId: string;
}

const WAKE_DROPS_KEY = `${PREFIX}.wakes`;

/** Sized for its own 2 KB value, not the index's. ~60 bytes per entry. */
const MAX_PENDING_WAKE_DROPS = 24;

/**
 * THE REMOVAL OF THE MAILBOX ON THIS PHONE, RECORDED BEFORE ANYTHING IS DELETED.
 *
 * A kill during the delete sequence used to leave the engine's store — with the account the next
 * bootstrap reuses, the mailbox row it attaches, and the mail — standing under a person who had
 * pressed remove. So the intent is written FIRST and cleared LAST, and the bootstrap reads it.
 * The value is the engine's ACCOUNT ID and nothing else, never an address: a durable record of
 * which mailbox somebody had is what a removal is supposed to end. Its own keystore value, so it
 * can never fail to be written because an unrelated index write is near iOS's 2 KB warning.
 */
const ENGINE_REMOVAL_KEY = `${PREFIX}.engine-removal`;

/** What {@link ServerProfileStore.markPendingWakeDrop} throws when that queue is full. */
export const WAKE_QUEUE_FULL =
  "this phone already has more unfinished wake removals than it can record";

/**
 * A SIGN-OUT A SERVER WAS NOT TOLD — the forget or the sign-out ran while it was out of reach, and
 * its session stays live there until it hears. The refresh token is kept because it is the only
 * thing `/auth/refresh/logout` accepts; it is never presented for a renewal, and it is sent with
 * the pin the pairing had. One keystore value per entry, their ids in a value of their own, so a
 * token never rides the profile index and an entry never makes an unrelated write fail.
 */
export interface PendingSignOut {
  id: string;
  /** The normalized origin the session lives on. */
  origin: string;
  /** The key the pairing enforced for that origin, or `null` where the trust store verifies it. */
  pin: string | null;
  refreshToken: string;
  /** The removal notice this request can settle. */
  profileId?: string;
  /** When the sign-out could not be told, epoch milliseconds. */
  owedSince: number;
}

const SIGN_OUTS_KEY = `${PREFIX}.signouts`;
const signOutKey = (id: string): string => `${PREFIX}.signout.${id}`;
const SIGN_OUT_NOTICES_KEY = `${PREFIX}.signout-notices`;

/** Enough to locate or replace a session, with no credential that can open it. */
export interface SignOutNotice {
  profileId: string;
  origin: string;
  deviceLabel?: string;
  deviceId?: string;
  previousSession?: string;
}
/** Eight sign-outs nobody heard is a phone that has been offline a long while; past it, none is kept. */
const MAX_PENDING_SIGN_OUTS = 8;

/**
 * One persisted wipe entry, defensively. A malformed member is DROPPED rather than throwing —
 * an unreadable index must lose the list and never the app (the same rule `readIndex` states) —
 * and the bare-string shape an earlier build wrote is read as "mail only, no profile left".
 */
function readWipe(raw: unknown): PendingWipe[] {
  if (typeof raw === "string") return raw === "" ? [] : [{ id: "", owner: raw }];
  if (typeof raw !== "object" || raw === null) return [];
  const w = raw as Partial<PendingWipe>;
  if (typeof w.owner !== "string" || w.owner === "") return [];
  return [{ id: typeof w.id === "string" ? w.id : "", owner: w.owner, ...(w.erased === true && { erased: true }) }];
}

/**
 * What a credential write answered. `superseded`: the row holds no token of the writer's chain (a
 * re-pair replaced the family, or the row was cleared), so nothing was written. `no_row`: the
 * profile is gone. A writer is admitted only over a token it has itself held.
 */
export type RefreshWrite = "landed" | "superseded" | "no_row";

/** Keystore-safe, unique-per-device id. Not a credential — collision-resistance suffices. */
function mintId(): string {
  return `p${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 6).toString(36)}`;
}

export class ServerProfileStore {
  private readonly kv: SecureKV;
  private readonly newId: () => string;
  /** The mutation chain — every write waits for the previous one's index to be on disk. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(kv: SecureKV, opts: { newId?: () => string } = {}) {
    this.kv = kv;
    this.newId = opts.newId ?? mintId;
  }

  /**
   * Was the index there but UNREADABLE? `readIndex` answers an empty index for both "absent" and
   * "corrupt", which is right for every ordinary reader — a lost list costs one scan each — and
   * catastrophic for {@link purgeAll}, where "there is nothing to purge" and "I cannot tell what
   * to purge" have opposite correct actions, and the second one leaves live credentials behind a
   * verdict that says they are gone.
   */
  private async indexUnreadable(): Promise<boolean> {
    const raw = await this.kv.get(PREFIX);
    if (raw === null) return false;
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed !== "object" || parsed === null;
    } catch {
      return true;
    }
  }

  private async readIndex(): Promise<Index> {
    const raw = await this.kv.get(PREFIX);
    if (raw === null) return { active: null, ids: [], wipes: [] };
    try {
      const parsed = JSON.parse(raw) as Partial<Index>;
      return {
        active: typeof parsed.active === "string" ? parsed.active : null,
        ids: Array.isArray(parsed.ids) ? parsed.ids.filter((i): i is string => typeof i === "string") : [],
        wipes: Array.isArray(parsed.wipes) ? parsed.wipes.flatMap(readWipe) : [],
      };
    } catch {
      // An unreadable index loses the LIST, never a mirror: profiles re-pair with one scan
      // each, and the stranded per-profile values are overwritten by their next add().
      return { active: null, ids: [], wipes: [] };
    }
  }

  /**
   * The ONE place the index is written, so no caller can drop a field it did not know about.
   * `wipes` was added after `add`, `remove` and `setActive` were each writing their own object
   * literal, and every one of those literals would have silently erased an owed deletion.
   */
  private async writeIndex(idx: Index): Promise<void> {
    await this.kv.set(PREFIX, JSON.stringify({
      active: idx.active,
      ids: idx.ids,
      // NO TRUNCATION HERE. The cap is enforced at `markPendingWipe`, where it can REFUSE;
      // a silent `slice` in the common writer would drop an unpaid debt on any write at all —
      // including one that had nothing to do with the queue.
      wipes: idx.wipes ?? [],
    } satisfies Index));
  }

  /**
   * Is this profile owed a forget? Read at LAUNCH, before anything boots: an entry naming a
   * profile means the person pressed Forget and the process died before the credential went.
   */
  async isOwedForget(profileId: string): Promise<boolean> {
    return (await this.readIndex()).wipes?.some((w) => w.id === profileId) === true;
  }

  private async readProfile(id: string): Promise<ServerProfile | null> {
    const raw = await this.kv.get(`${PREFIX}.${id}`);
    if (raw === null) return null;
    try {
      const p = JSON.parse(raw) as Partial<ServerProfile>;
      if (
        typeof p.origin !== "string" || typeof p.accountId !== "string" ||
        typeof p.flavor !== "string"
      ) return null;
      return {
        id,
        origin: p.origin,
        flavor: p.flavor,
        accountId: p.accountId,
        ...(typeof p.deviceLabel === "string" && { deviceLabel: p.deviceLabel }),
        ...(typeof p.deviceId === "string" && { deviceId: p.deviceId }),
        refreshToken: typeof p.refreshToken === "string" ? p.refreshToken : null,
        // Absent in every row written before the field, and absent is exactly right: those rows
        // hold no unanswered attempt, so their next rotation mints a fresh id and the server
        // reads a presentation naming none — the strict arm, which is what they had.
        refreshAttempt: typeof p.refreshAttempt === "string" ? p.refreshAttempt : null,
        // Absent in rows written before pinning existed, and absent for every origin that never
        // needed one — the same `null`, and correctly so: the pairing seam decides whether an
        // origin REQUIRES a pin from the origin's own shape, not from whether a row carries one.
        pin: typeof p.pin === "string" ? p.pin : null,
        // Absent in every row written before the base was measured, and an EMPTY string is read as
        // absent too — a base of "" would compose `/sync` as a relative path and fetch would throw
        // on it. See {@link ServerProfile.apiBase}: absent means the origin.
        apiBase: typeof p.apiBase === "string" && p.apiBase.trim() !== "" ? p.apiBase.trim() : null,
      };
    } catch {
      return null;
    }
  }

  private async writeProfile(p: ServerProfile): Promise<void> {
    const { id, ...body } = p;
    await this.kv.set(`${PREFIX}.${id}`, JSON.stringify(body));
  }

  /** Serialize a mutation behind every earlier one. Failures don't poison the chain. */
  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const run = this.chain.then(op, op);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Every profile, index order. Rows whose value is gone or unreadable are dropped, not thrown. */
  async list(): Promise<ServerProfile[]> {
    const idx = await this.readIndex();
    const rows = await Promise.all(idx.ids.map((id) => this.readProfile(id)));
    return rows.filter((r): r is ServerProfile => r !== null);
  }

  /** The profile the app boots, or null (nothing paired / first launch). */
  async active(): Promise<ServerProfile | null> {
    const idx = await this.readIndex();
    return idx.active === null ? null : this.readProfile(idx.active);
  }

  /**
   * Add a pairing and make it active. Same (origin, accountId) ⇒ the standing profile is
   * UPDATED in place (fresh flavor + refresh token, same id) — a re-pair, never a duplicate.
   * The origin must arrive normalized (the header's contract with the pairing seam).
   */
  add(input: {
    origin: string; flavor: string; accountId: string; refreshToken: string;
    deviceLabel?: string;
    deviceId?: string;
    /** See {@link ServerProfile.pin}. Omitted is `null` — an origin that needs no pin. */
    pin?: string | null;
    /** See {@link ServerProfile.apiBase}. Omitted is `null` — the API is at the origin. */
    apiBase?: string | null;
  }): Promise<ServerProfile> {
    return this.enqueue(async () => {
      if (input.origin !== input.origin.trim().replace(/\/+$/, "").toLowerCase()) {
        throw new StoreFault("origin_not_normalized", `profile origin must arrive normalized: "${input.origin}"`);
      }
      if (!input.accountId.trim()) throw new StoreFault("account_id_missing", "a profile needs the server-verified account id");
      const idx = await this.readIndex();
      const existing = (await Promise.all(idx.ids.map((id) => this.readProfile(id)))).find(
        (p) => p !== null && p.origin === input.origin && p.accountId === input.accountId,
      );
      const profile: ServerProfile = {
        id: existing ? existing.id : this.newId(),
        origin: input.origin,
        flavor: input.flavor,
        accountId: input.accountId,
        ...(input.deviceLabel && { deviceLabel: input.deviceLabel }),
        ...(input.deviceId && { deviceId: input.deviceId }),
        refreshToken: input.refreshToken,
        // A fresh pairing is a fresh family: whatever attempt the OLD credential left unanswered
        // names a row on a family this token has nothing to do with, and carrying it forward
        // would offer the server an id that can only ever miss.
        refreshAttempt: null,
        // A RE-PAIR REPLACES THE PIN rather than keeping the old one. That is the rotation
        // story: a desktop that was reinstalled presents a new key, and the only way this phone
        // ever accepts it is the person scanning a fresh code from that machine.
        pin: input.pin ?? null,
        // A RE-PAIR REPLACES THE BASE for the pin's reason one field down: the pairing seam has
        // just MEASURED where this server's API answers, and that measurement is newer than
        // whatever the standing row holds. An operator who moved their stack behind a proxy is
        // the case, and one scan is the whole remedy.
        apiBase: input.apiBase ?? null,
      };
      // The index learns the id before the credential exists. The other order could create a
      // credential nothing names: a kill after the profile value landed and before the index
      // did left a live refresh token under a key in no list — the fresh-install purge walks
      // `idx.ids`, so it never asked for it, and its "every key was read back" is vacuous for
      // a key it cannot name. Reversed, the same kill leaves an id with no value behind it,
      // which every reader already handles: `list()` drops such rows, `active()` answers null,
      // `purgeAll` removes nothing. An index entry that over-names is recoverable; a
      // credential that nothing names is not.
      await this.writeIndex({
        ...idx,
        active: profile.id,
        ids: existing ? idx.ids : [...idx.ids, profile.id],
      });
      // AND THE ORDER IS ONLY WORTH ANYTHING IF THE FIRST WRITE LANDED. A `set` that resolved
      // without storing puts us straight back in the state the reordering exists to prevent: the
      // credential written next under a key no list names, invisible to the purge that walks the
      // list. Read it back BEFORE the secret is written, not after.
      if (!(await this.readIndex()).ids.includes(profile.id)) {
        throw new StoreFault("pairing_not_recorded", `this phone could not record the pairing "${profile.id}" before storing it`);
      }
      await this.writeProfile(profile);
      // AND THE VALUE IS READ BACK. A re-pair keeps the row id, so a write that resolved without
      // storing leaves the previous family's row, which the new pairing's manager can never write
      // (its chain holds only the redeem's token). Refused, so the pairing seam closes the minted
      // session and says the pairing was not stored.
      if ((await this.readProfile(profile.id))?.refreshToken !== profile.refreshToken) {
        throw new StoreFault("pairing_not_recorded", `this phone could not store the pairing "${profile.id}"`);
      }
      return profile;
    });
  }

  /**
   * Add the row for a mailbox this phone itself organizes — the one deliberate credential-less
   * row. {@link add} requires a refresh token because a pairing without one cannot open
   * anything, right for every origin on a network. This row is the other kind: no server, no
   * token — a relaunch opens the mailbox with the password the engine sealed under its own key
   * ring (see {@link ServerProfile.refreshToken}). Everything else is `add`'s ceremony
   * verbatim: same `(origin, accountId)` identity, index before value, the read-back that
   * refuses an unrecorded row. `add` is not reused with a nullable token — widening it would
   * let any caller store a pairing that can never connect. `activate: false` lists the row and leaves
   * the active one alone: a store a refused Connect found is listed, not opened.
   */
  addStandalone(
    input: { origin: string; flavor: string; accountId: string }, opts: { activate?: boolean } = {},
  ): Promise<ServerProfile> {
    return this.enqueue(async () => {
      if (input.origin !== input.origin.trim().replace(/\/+$/, "").toLowerCase()) {
        throw new StoreFault("origin_not_normalized", `profile origin must arrive normalized: "${input.origin}"`);
      }
      if (!input.accountId.trim()) throw new StoreFault("account_id_missing", "a profile needs the server-verified account id");
      const idx = await this.readIndex();
      const existing = (await Promise.all(idx.ids.map((id) => this.readProfile(id)))).find(
        (p) => p !== null && p.origin === input.origin && p.accountId === input.accountId,
      );
      const profile: ServerProfile = {
        id: existing ? existing.id : this.newId(),
        origin: input.origin,
        flavor: input.flavor,
        accountId: input.accountId,
        refreshToken: null,
        /* AND NO ATTEMPT: the standalone door mints its own bearer per launch, so there is no
           family a server could judge and no rotation that could go unanswered. */
        refreshAttempt: null,
        /* NO PIN AND NO BASE. There is no certificate to pin — nothing leaves the device — and the
           API answers at the origin, which is what an absent base already means. */
        pin: null,
        apiBase: null,
      };
      await this.writeIndex({
        ...idx,
        active: opts.activate === false ? idx.active : profile.id,
        ids: existing ? idx.ids : [...idx.ids, profile.id],
      });
      if (!(await this.readIndex()).ids.includes(profile.id)) {
        throw new StoreFault("pairing_not_recorded", `this phone could not record the pairing "${profile.id}" before storing it`);
      }
      await this.writeProfile(profile);
      /* READ BACK. `add`'s read-back is the index's, because the value it writes next is a secret
         it must not write under a name nothing lists. This row holds no secret, and the failure it
         has to catch is the other one: a keystore that took the write and kept nothing leaves the
         app live on a mailbox the next launch cannot find, with nothing saying so. */
      if ((await this.readProfile(profile.id)) === null) {
        throw new StoreFault("pairing_not_recorded", `this phone could not store the mailbox it organizes ("${profile.id}")`);
      }
      return profile;
    });
  }

  /** Forget a pairing on this phone. (The server's Devices list is the server-side take-back.) */
  remove(id: string): Promise<void> {
    return this.enqueue(async () => {
      // ── THE CREDENTIAL FIRST, READ BACK, AND ONLY THEN THE INDEX ─────────────────────────
      //
      // A keystore `remove` that REFUSED is indistinguishable from one that worked until
      // somebody asks, and what survives it is a refresh token — the one residue of a forget
      // that can still open the mailbox. Dropping the id from the index first would make that
      // refusal INVISIBLE in the worst way: the server would vanish from the picker while its
      // credential stayed readable under a key nothing lists any more. So the value goes, the
      // value is read back, and the row leaves the list only once it is really gone.
      await this.kv.remove(`${PREFIX}.${id}`);
      // `kv.get`, not `readProfile`: that maps "absent" and "present but unreadable" to the same
      // `null`, so a malformed value surviving a refused remove read as an empty keystore — and
      // the id then left the index, which is the only durable name those credential-bearing
      // bytes had. Whether the value PARSES is not the question a removal asks.
      if ((await this.kv.get(`${PREFIX}.${id}`)) !== null) {
        throw new StoreFault("pairing_still_held", `this phone still holds the pairing "${id}" — the keystore refused to forget it`);
      }
      if (!(await forgetStoredVerdict(id, this.kv))) {
        throw new StoreFault("pairing_still_listed", "the keystore refused to remove the pairing's access verdict");
      }
      const idx = await this.readIndex();
      await this.writeIndex({
        ...idx,
        active: idx.active === id ? null : idx.active,
        ids: idx.ids.filter((i) => i !== id),
      });
      if ((await this.readIndex()).ids.includes(id)) {
        throw new StoreFault("pairing_still_listed", `this phone still lists the pairing "${id}" — the keystore refused to forget it`);
      }
    });
  }

  /**
   * Remove an erased account's own rows (`account-rows.ts`), each read back: answers the keys still held. Never a
   * pairing's row, which leaves through {@link remove}.
   */
  forgetRows(keys: readonly string[]): Promise<string[]> {
    return this.enqueue(async () => {
      const held: string[] = [];
      for (const key of keys) {
        try {
          await this.kv.remove(key);
        } catch {
          /* the read-back below is the judge */
        }
        let still = true;
        try {
          still = (await this.kv.get(key)) !== null;
        } catch {
          /* unreadable: not claimed gone */
        }
        if (still) held.push(key);
      }
      return held;
    });
  }

  /** Switch which profile the app boots. Unknown id ⇒ refused, the index untouched. */
  setActive(id: string): Promise<void> {
    return this.enqueue(async () => {
      const idx = await this.readIndex();
      if (!idx.ids.includes(id)) throw new StoreFault("no_such_profile", `no server profile "${id}" on this phone`);
      await this.writeIndex({ ...idx, active: id });
    });
  }

  /**
   * THE HOLDER'S WRITE, compared and set inside the queue `add` runs in. `held` is every token the
   * writing manager has held: a row holding one of them is that manager's, however far behind a
   * failed write left it; a row holding any other token belongs to a newer family (a re-pair), and
   * a cleared row admits nobody. Checked here, because a check before `enqueue` is stale by then.
   */
  private holderWrite(
    id: string, held: ReadonlySet<string>, next: (p: ServerProfile) => ServerProfile,
  ): Promise<RefreshWrite> {
    return this.enqueue(async () => {
      const p = await this.readProfile(id);
      if (p === null) return "no_row"; // forgotten mid-rotation — nothing to persist into
      if (p.refreshToken === null || !held.has(p.refreshToken)) return "superseded";
      await this.writeProfile(next(p));
      return "landed";
    });
  }

  /**
   * The BearerManager vault's write half — every successful rotation lands here. It CLEARS the
   * armed attempt in the same write, because adopting the answer is exactly what makes the
   * attempt answered; two writes could leave a fresh token beside a stale attempt id if the
   * process died between them. `held` is the writing manager's chain.
   */
  saveRefreshToken(id: string, refreshToken: string, held: ReadonlySet<string>): Promise<RefreshWrite> {
    return this.holderWrite(id, held, (p) => ({ ...p, refreshToken, refreshAttempt: null }));
  }

  /**
   * ARM AN ATTEMPT — durably, BEFORE the refresh request is submitted. That order is the whole
   * point: a name written after the answer would not exist in the one case it is for, the answer
   * that never comes. `head`, the token the attempt presents, is written beside it: a row a
   * failed save left behind catches up here, and a kill after this write relaunches on the pair
   * the server can answer as a retry.
   */
  armRefreshAttempt(id: string, attemptId: string, head: string, held: ReadonlySet<string>): Promise<RefreshWrite> {
    return this.holderWrite(id, held, (p) => ({ ...p, refreshToken: head, refreshAttempt: attemptId }));
  }

  /**
   * RECORD WHERE THIS SERVER'S API ANSWERS — the repair path for a row stored before the base was
   * measured (`net/pairing.ts#buildSession`). See {@link ServerProfile.apiBase}.
   *
   * {@link saveRefreshToken}'s exact shape, including its missing-row NO-OP and for the same
   * reason: a profile forgotten while the probe was in flight has nothing to persist into, and
   * writing one here would resurrect a pairing somebody asked to forget — the shape the pending-wipe
   * queue exists to prevent.
   */
  setApiBase(id: string, apiBase: string): Promise<void> {
    return this.enqueue(async () => {
      const p = await this.readProfile(id);
      if (p === null) return;
      await this.writeProfile({ ...p, apiBase });
    });
  }

  /**
   * The vault's take-back — a refresh REFUSAL (the server judged the token) clears the
   * credential but KEEPS the profile row, so the picker can say "pairing ended — scan again"
   * instead of the server silently vanishing from the list. The attempt goes with it. Only a
   * manager whose chain holds the row's token clears it: an old family's death must not end a re-pair.
   */
  clearRefreshToken(id: string, held: ReadonlySet<string>): Promise<RefreshWrite> {
    return this.holderWrite(id, held, (p) => ({ ...p, refreshToken: null, refreshAttempt: null }));
  }

  /* ── the owed deletions (see {@link Index.wipes}) ─────────────────────────────────────── */

  /** Forgets this phone still owes, oldest first — the order a launch pays them in. */
  async pendingWipes(): Promise<PendingWipe[]> {
    return [...((await this.readIndex()).wipes ?? [])];
  }

  /**
   * Record that a forget is owed — the FIRST act, before the credential is removed and before
   * the database is touched. Idempotent on the mirror key; a re-marked entry keeps its place in
   * the queue rather than jumping it, but DOES adopt a profile id it did not have (a second
   * forget of a re-paired server must remove the new row too).
   */
  markPendingWipe(profileId: string, ownerKey: string, erased = false): Promise<void> {
    return this.enqueue(async () => {
      const idx = await this.readIndex();
      const owed = idx.wipes ?? [];
      const held = owed.find((w) => w.owner === ownerKey);
      if (!held && owed.length >= MAX_PENDING_WIPES) throw new StoreFault("wipe_queue_full", WIPE_QUEUE_FULL);
      const entry: PendingWipe = {
        id: profileId || held?.id || "",
        owner: ownerKey,
        ...((erased || held?.erased === true) && { erased: true }),
      };
      if (held?.id === entry.id && held?.erased === entry.erased) return;
      const wipes = held ? owed.map((w) => w === held ? entry : w) : [...owed, entry];
      await this.writeIndex({ ...idx, wipes });
      // ── AND THE INTENT IS READ BACK, BEFORE ANYTHING IS DESTROYED ──────────────────────
      //
      // "Persist the decision first" is only worth anything if the persistence is checked. A
      // keystore `set` that resolved without storing left this queue EMPTY while the forget went
      // on to remove the credential and then promise, on screen, that the app would try the
      // deletion again at the next launch — and nothing could, because the entry naming the
      // mirror was never there. The caller refuses the whole forget on this throw, with the
      // credential still in place, which is the recoverable state.
      const back = (await this.readIndex()).wipes ?? [];
      if (!back.some((w) => w.owner === ownerKey && w.id === entry.id && w.erased === entry.erased)) {
        throw new StoreFault("wipe_not_recorded", `this phone could not record that "${ownerKey}" is owed a deletion`);
      }
    });
  }

  /**
   * The forget landed and was read back at both stores. Clearing is the LAST act, so a kill
   * anywhere before it leaves the debt owed and the next launch finishes it.
   */
  clearPendingWipe(ownerKey: string): Promise<void> {
    return this.enqueue(async () => {
      const idx = await this.readIndex();
      const owed = idx.wipes ?? [];
      if (!owed.some((w) => w.owner === ownerKey)) return;
      await this.writeIndex({ ...idx, wipes: owed.filter((w) => w.owner !== ownerKey) });
      // READ BACK, for the same reason the mark does — and the failure here is the nastier of
      // the two. A clear that resolved without storing leaves a STALE debt against an owner key
      // whose mirror is already gone: the forget reports success, the person re-pairs the same
      // server, and the next launch's drain collects the old debt against the NEW mirror and
      // deletes the mailbox they just re-authorized. The debt outliving its purpose is worse
      // than the debt never being written.
      if ((await this.readIndex()).wipes?.some((w) => w.owner === ownerKey) === true) {
        throw new StoreFault("wipe_still_owed", `this phone still records a deletion owed for "${ownerKey}"`);
      }
    });
  }

  /* ── the owed WAKE-ROW deletions (see {@link PendingWakeDrop}) ────────────────────────── */

  /** Wake rows this phone still owes a server. Oldest first — the order a launch pays them in. */
  async pendingWakeDrops(): Promise<PendingWakeDrop[]> {
    const raw = await this.kv.get(WAKE_DROPS_KEY);
    if (raw === null) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.flatMap((d): PendingWakeDrop[] => {
        if (typeof d !== "object" || d === null) return [];
        const w = d as Partial<PendingWakeDrop>;
        if (typeof w.profileId !== "string" || typeof w.subscriptionId !== "string") return [];
        if (w.profileId === "" || w.subscriptionId === "") return [];
        return [{ profileId: w.profileId, subscriptionId: w.subscriptionId }];
      });
    } catch {
      return [];
    }
  }

  /**
   * Record a wake row this phone failed to take down. Idempotent on the subscription id.
   *
   * A FULL QUEUE REFUSES rather than evicting, for {@link Index.wipes}'s reason one surface
   * over: an entry is the only remaining record of a row a server is still dialling, so
   * dropping the oldest would strand it permanently and silently. Reaching the cap means many
   * consecutive failures against unreachable servers, which is a device or network condition
   * and not a usage pattern.
   */
  markPendingWakeDrop(profileId: string, subscriptionId: string): Promise<void> {
    return this.enqueue(async () => {
      const owed = await this.pendingWakeDrops();
      if (owed.some((d) => d.subscriptionId === subscriptionId)) return;
      if (owed.length >= MAX_PENDING_WAKE_DROPS) throw new StoreFault("wake_queue_full", WAKE_QUEUE_FULL);
      await this.kv.set(WAKE_DROPS_KEY, JSON.stringify([...owed, { profileId, subscriptionId }]));
      // READ BACK, for {@link Index.wipes}'s reason one queue over: a keystore `set` that
      // resolved without storing would leave the caller free to fire a delete whose only
      // retryable record does not exist.
      if (!(await this.pendingWakeDrops()).some((d) => d.subscriptionId === subscriptionId)) {
        throw new StoreFault("wake_not_recorded", `this phone could not record that wake registration "${subscriptionId}" is owed a removal`);
      }
    });
  }

  /** The server confirmed the row is gone (2xx, or 404 — absent is the whole ask). */
  clearPendingWakeDrop(subscriptionId: string): Promise<void> {
    return this.enqueue(async () => {
      const owed = await this.pendingWakeDrops();
      const left = owed.filter((d) => d.subscriptionId !== subscriptionId);
      if (left.length === owed.length) return;
      if (left.length === 0) await this.kv.remove(WAKE_DROPS_KEY);
      else await this.kv.set(WAKE_DROPS_KEY, JSON.stringify(left));
      // Read back, on `clearPendingWipe`'s rule: a stale debt is retried against a server that
      // no longer owes anything, and on a re-registered endpoint that is a live row being taken
      // down under the profile now using it.
      if ((await this.pendingWakeDrops()).some((d) => d.subscriptionId === subscriptionId)) {
        throw new StoreFault("wake_still_owed", `this phone still records a wake removal owed for "${subscriptionId}"`);
      }
    });
  }

  async signOutNotices(): Promise<SignOutNotice[]> {
    const raw = await this.kv.get(SIGN_OUT_NOTICES_KEY);
    if (raw === null) return [];
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows)) return [];
    return rows.filter((row): row is SignOutNotice => row !== null && typeof row === "object"
      && typeof row.profileId === "string" && typeof row.origin === "string"
      && (row.deviceLabel === undefined || typeof row.deviceLabel === "string")
      && (row.deviceId === undefined || typeof row.deviceId === "string")
      && (row.previousSession === undefined || typeof row.previousSession === "string"));
  }

  /** A retry in the queue can still resolve its own notice automatically. */
  async unresolvedSignOutNotices(): Promise<SignOutNotice[]> {
    const [notices, retries] = await Promise.all([this.signOutNotices(), this.pendingSignOuts()]);
    return notices.filter((notice) => !retries.some((entry) => entry.profileId === notice.profileId));
  }

  markSignOutNotice(notice: SignOutNotice): Promise<void> {
    return this.enqueue(async () => {
      const rows = await this.signOutNotices();
      const current = { ...rows.find((row) => row.profileId === notice.profileId), ...notice };
      await this.kv.set(SIGN_OUT_NOTICES_KEY, JSON.stringify([...rows.filter((row) => row.profileId !== notice.profileId), current]));
      if (!(await this.signOutNotices()).some((row) => row.profileId === current.profileId
        && row.origin === current.origin && row.previousSession === current.previousSession && row.deviceId === current.deviceId)) {
        throw new StoreFault("sign_out_notice_not_recorded", "this phone could not record an unfinished sign-out");
      }
    });
  }

  clearSignOutNotice(profileId: string): Promise<void> {
    return this.enqueue(async () => {
      const rows = await this.signOutNotices();
      if (!rows.some((row) => row.profileId === profileId)) return;
      await this.kv.set(SIGN_OUT_NOTICES_KEY, JSON.stringify(rows.filter((row) => row.profileId !== profileId)));
    });
  }

  /* ── the owed SIGN-OUTS (see {@link PendingSignOut}) ──────────────────────────────────── */

  private async signOutIds(): Promise<string[]> {
    try {
      const parsed: unknown = JSON.parse((await this.kv.get(SIGN_OUTS_KEY)) ?? "[]");
      return Array.isArray(parsed) ? parsed.filter((i): i is string => typeof i === "string" && i !== "") : [];
    } catch {
      return [];
    }
  }

  private async readSignOut(id: string): Promise<PendingSignOut | null> {
    try {
      const p = JSON.parse((await this.kv.get(signOutKey(id))) ?? "null") as Partial<PendingSignOut> | null;
      if (p === null || typeof p.origin !== "string" || typeof p.refreshToken !== "string" || p.refreshToken === ""
        || typeof p.owedSince !== "number") return null;
      return {
        id, origin: p.origin, pin: typeof p.pin === "string" ? p.pin : null, refreshToken: p.refreshToken,
        owedSince: p.owedSince,
        ...(typeof p.profileId === "string" && { profileId: p.profileId }),
      };
    } catch {
      return null;
    }
  }

  /** Sign-outs this phone still owes a server, oldest first. An id whose value is gone is skipped. */
  async pendingSignOuts(): Promise<PendingSignOut[]> {
    const rows = await Promise.all((await this.signOutIds()).map((id) => this.readSignOut(id)));
    return rows.filter((r): r is PendingSignOut => r !== null);
  }

  /**
   * Record a sign-out the server was not told, read back. The id goes into the list before the token
   * is written ({@link add}'s order: a name with no value is skipped, a token nothing names is not
   * reachable). A full list refuses and records nothing; so does a token already owed.
   */
  markPendingSignOut(input: Pick<PendingSignOut, "origin" | "pin" | "refreshToken" | "profileId">): Promise<PendingSignOut> {
    return this.enqueue(async () => {
      const ids = await this.signOutIds();
      const held = (await Promise.all(ids.map((id) => this.readSignOut(id))))
        .find((e) => e !== null && e.refreshToken === input.refreshToken);
      if (held) return held;
      if (ids.length >= MAX_PENDING_SIGN_OUTS) {
        throw new StoreFault("sign_out_queue_full", "this phone already has more unfinished sign-outs than it can record");
      }
      const entry: PendingSignOut = { id: `s${mintId()}`, ...input, owedSince: Date.now() };
      await this.kv.set(SIGN_OUTS_KEY, JSON.stringify([...ids, entry.id]));
      if (!(await this.signOutIds()).includes(entry.id)) {
        throw new StoreFault("sign_out_not_recorded", "this phone could not record that a server is owed a sign-out");
      }
      const { id, ...body } = entry;
      await this.kv.set(signOutKey(id), JSON.stringify(body));
      if ((await this.readSignOut(id))?.refreshToken !== entry.refreshToken) {
        throw new StoreFault("sign_out_not_recorded", "this phone could not record that a server is owed a sign-out");
      }
      return entry;
    });
  }

  /** The server heard it, or never will: the token first, read back, then its name. */
  clearPendingSignOut(id: string): Promise<void> {
    return this.enqueue(async () => {
      await this.kv.remove(signOutKey(id));
      if ((await this.kv.get(signOutKey(id))) !== null) {
        throw new StoreFault("sign_out_still_owed", "this phone still holds a sign-out it owes a server");
      }
      const left = (await this.signOutIds()).filter((i) => i !== id);
      if (left.length === 0) await this.kv.remove(SIGN_OUTS_KEY);
      else await this.kv.set(SIGN_OUTS_KEY, JSON.stringify(left));
      if ((await this.signOutIds()).includes(id)) {
        throw new StoreFault("sign_out_still_owed", "this phone still holds a sign-out it owes a server");
      }
    });
  }

  /* ── the removal of the mailbox on this phone (see {@link ENGINE_REMOVAL_KEY}) ─────────── */

  /**
   * Record that this phone's own mailbox is being removed — the FIRST act, before the key, the
   * store or the row is touched. Read back, on {@link markPendingWipe}'s rule: a `set` that
   * resolves without storing would leave the engine's bootstrap with nothing to refuse on, and
   * the caller refuses the whole removal on this throw, with everything still in place.
   */
  markEngineRemoval(accountId: string): Promise<void> {
    return this.enqueue(async () => {
      await this.kv.set(ENGINE_REMOVAL_KEY, accountId);
      if ((await this.kv.get(ENGINE_REMOVAL_KEY)) !== accountId) {
        throw new StoreFault("engine_removal_not_recorded",
          "this phone could not record that the mailbox on it is being removed");
      }
    });
  }

  /** The account whose removal is recorded and unfinished, or `null`. The engine's bootstrap reads it. */
  async engineRemoval(): Promise<string | null> {
    const held = await this.kv.get(ENGINE_REMOVAL_KEY);
    return held === null || held.trim() === "" ? null : held.trim();
  }

  /**
   * The removal landed at every store and was read back at each — the LAST act, so a kill
   * anywhere before it leaves the record standing and the next bootstrap finishes the deletion.
   * Read back for {@link clearPendingWipe}'s reason: a record that survives being cleared would
   * refuse every later launch of a door the person has already taken again.
   */
  clearEngineRemoval(): Promise<void> {
    return this.enqueue(async () => {
      await this.kv.remove(ENGINE_REMOVAL_KEY);
      if ((await this.kv.get(ENGINE_REMOVAL_KEY)) !== null) {
        throw new StoreFault("engine_removal_still_recorded",
          "this phone still records an unfinished removal of the mailbox on it");
      }
    });
  }

  /**
   * Remove every pairing this phone holds — the first-launch purge (`install-marker.ts`). iOS
   * Keychain items survive an app delete and are readable again by the same bundle id, so a
   * reinstall used to open the mailbox with no ceremony. Every key is read back, and the index
   * is the last thing to go: a best-effort loop swallowed a refused `remove`, deleted the
   * index anyway, and stamped the install as purged — a live refresh token stranded under a
   * key nothing lists, never retried. The loop tries every key (a refusal on one must not skip
   * the others), reads each back, and throws if any survives, before the index is touched:
   * while a value is still there, its name is the only way back to it.
   */
  purgeAll(): Promise<void> {
    return this.enqueue(async () => {
      // AN UNREADABLE INDEX IS NOT AN EMPTY ONE, and here the difference is the whole verdict.
      // `readIndex` answers empty for a corrupt value — correct for readers, who lose a list —
      // but this walk would then find nothing to remove, report a completed purge, and leave
      // every indexed credential in the keystore under keys it never asked about. The caller
      // turns this into `purge-refused`, which retries at every launch.
      if (await this.indexUnreadable()) {
        throw new StoreFault("index_unreadable", "this phone's pairing index could not be read, so it cannot be purged");
      }
      const idx = await this.readIndex();
      const survivors: string[] = [];
      for (const id of idx.ids) {
        try {
          await this.kv.remove(`${PREFIX}.${id}`);
        } catch {
          /* the read-back below is the judge, not this catch */
        }
        // `kv.get` and not `readProfile`: an unparseable value reads as `null` there, and for a
        // purge "still present" is the question, not "still valid".
        if ((await this.kv.get(`${PREFIX}.${id}`)) !== null) survivors.push(id);
      }
      // The sign-outs the earlier installation owed hold its refresh tokens too.
      for (const id of await this.signOutIds()) {
        try {
          await this.kv.remove(signOutKey(id));
        } catch {
          /* the read-back below is the judge */
        }
        if ((await this.kv.get(signOutKey(id))) !== null) survivors.push(id);
      }
      if (survivors.length > 0) {
        throw new StoreFault("purge_refused",
          `the keystore refused to purge ${survivors.length} pairing(s) (${survivors.join(", ")}) — ` +
            `their credentials are still on this phone`,
        );
      }
      // The wake queue goes too: its entries name profiles that are being purged, so a retry
      // after this could only ever present a credential that no longer exists.
      try {
        await this.kv.remove(WAKE_DROPS_KEY);
      } catch {
        /* the index below is what makes the purge real; this is tidying */
      }
      try {
        await this.kv.remove(SIGN_OUTS_KEY);
      } catch {
        /* names whose values are gone name nothing */
      }
      await this.kv.remove(SIGN_OUT_NOTICES_KEY).catch(() => undefined);
      /* AND THE UNFINISHED REMOVAL. This runs when the app CONTAINER is new, which is where the
         engine store lived — so the removal it records has been completed by the uninstall, and a
         record kept past that would refuse the first mailbox of a fresh install for ever. */
      try {
        await this.kv.remove(ENGINE_REMOVAL_KEY);
      } catch {
        /* same: tidying, and a fresh install has no store for it to describe */
      }
      await this.kv.remove(PREFIX);
      if ((await this.kv.get(PREFIX)) !== null) {
        throw new StoreFault("index_not_removed", "the keystore refused to remove the pairing index");
      }
    });
  }
}
