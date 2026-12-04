import { randomBytes, createCipheriv, createDecipheriv, createHash, hkdfSync } from "node:crypto";

// KeyProvider — envelope encryption. A random per-secret DEK encrypts the plaintext
// (AES-256-GCM); the DEK is wrapped by a versioned KEK. The default `StaticKeyProvider` holds
// KEKs in-process (tests + a stopgap for a real EU-region KMS later); `keyVersion` travels so
// rotation is possible. Moved to `@trafficflow/core`: the always-on worker needs the same
// primitive to decrypt `mailbox_credentials` at boot, and the worker may only depend on core +
// db; the auth layer re-exports the same symbols, so the auth surface is unchanged. Whichever
// host holds a KEK — the API and now the worker — holds credential-decrypting material; both run
// at the same trust level.

export interface KeyProvider {
  /** Envelope-encrypt `plaintext`; returns an opaque token + the KEK version used. */
  encrypt(plaintext: string, associatedData?: string): Promise<{ ciphertext: string; keyVersion: number }>;
  /** Inverse of {@link encrypt}. `keyVersion` selects the KEK that wrapped the DEK. */
  decrypt(ciphertext: string, keyVersion: number, associatedData?: string): Promise<string>;
  /** The KEK version new secrets are encrypted under. */
  currentKeyVersion(): number;
  /**
   * A 32-byte subkey for one purpose: HKDF-SHA256 over the CURRENT KEK, `info` naming the purpose.
   * The KEK's bytes never leave the provider; a rotation changes every subkey, which a caller
   * keyed on one accepts by name (the auth throttle resets one window).
   */
  deriveSubkey(info: string): Buffer;
  /** A purpose subkey under a loaded KEK version, for durable keyed identifiers. */
  deriveSubkeyForVersion?(version: number, info: string): Buffer;
  /** Every KEK version still loaded by this process, oldest first. */
  loadedKeyVersions?(): readonly number[];
}

interface Envelope {
  wdek: string;  // wrapped DEK
  div: string;   // DEK-wrap IV
  dtag: string;  // DEK-wrap auth tag
  iv: string;    // data IV
  tag: string;   // data auth tag
  ct: string;    // ciphertext
  /** Present on envelopes authenticated with caller-supplied associated data. */
  aad?: true;
}

const AES = "aes-256-gcm";

/**
 * Reject a ring in which two VERSIONS hold identical bytes. A "rotation" that reuses key material
 * is a cryptographic no-op with a persisted lie attached: new rows carry the new `key_version`
 * while the old bytes still decrypt them, and because both hosts agree on the duplicated ring,
 * the drift fingerprint shows nothing wrong. Failing at load is the only cheap place; after rows
 * carry the new version it is a data-correction exercise. The error names ONLY the version
 * numbers — never the bytes, a prefix or a digest: boot failures end up in logs. Duplicates are
 * detected on the BYTES via an in-process SHA-256 (no hex copy interned), so uppercase and
 * lowercase hex of one key are one key.
 */
function assertDistinctKekBytes(keks: ReadonlyMap<number, Buffer>): void {
  const byDigest = new Map<string, number[]>();
  for (const [v, k] of [...keks.entries()].sort((a, b) => a[0] - b[0])) {
    const digest = createHash("sha256").update(k).digest("base64");
    const versions = byDigest.get(digest);
    if (versions) versions.push(v);
    else byDigest.set(digest, [v]);
  }
  const dupes = [...byDigest.values()].filter((vs) => vs.length > 1);
  if (dupes.length) {
    const groups = dupes.map((vs) => vs.map((v) => `V${v}`).join(" = ")).join("; ");
    throw new Error(
      `KEK versions hold identical bytes: ${groups}. A rotation that reuses key material ` +
      "is a cryptographic no-op — rows stamped with the new version still decrypt under " +
      "the old bytes, and both hosts agree, so ring-drift monitoring cannot see it. " +
      "Generate a fresh 32-byte KEK for each version.",
    );
  }
}

export class StaticKeyProvider implements KeyProvider {
  private readonly keks: Map<number, Buffer>;
  private readonly current: number;

  /** The highest loaded version writes by default. A staged key can be opened before activation. */
  constructor(keks: Record<number, Buffer>, activeVersion?: number) {
    this.keks = new Map(Object.entries(keks).map(([v, k]) => [Number(v), k]));
    if (this.keks.size === 0) throw new Error("StaticKeyProvider requires at least one KEK");
    for (const [v, k] of this.keks) {
      if (k.length !== 32) throw new Error(`KEK v${v} must be 32 bytes (AES-256)`);
    }
    // Checked here as well as in `readKeks`: the env loader is not the only door to a
    // provider, and a hand-built ring must obey the same invariant.
    assertDistinctKekBytes(this.keks);
    this.current = activeVersion ?? Math.max(...this.keks.keys());
    if (!this.keks.has(this.current)) throw new Error("active KEK version is not loaded");
  }

  /** Convenience: a single-version provider from a 32-byte secret (tests). */
  static fromSecret(secret: Buffer, version = 1): StaticKeyProvider {
    return new StaticKeyProvider({ [version]: secret });
  }

  currentKeyVersion(): number {
    return this.current;
  }

  deriveSubkey(info: string): Buffer {
    return Buffer.from(hkdfSync("sha256", this.kek(this.current), Buffer.alloc(0), info, 32));
  }

  deriveSubkeyForVersion(version: number, info: string): Buffer {
    return Buffer.from(hkdfSync("sha256", this.kek(version), Buffer.alloc(0), info, 32));
  }

  loadedKeyVersions(): readonly number[] {
    return [...this.keks.keys()].sort((a, b) => a - b);
  }

  private kek(version: number): Buffer {
    const k = this.keks.get(version);
    if (!k) throw new Error(`no KEK for version ${version}`);
    return k;
  }

  async encrypt(plaintext: string, associatedData?: string): Promise<{ ciphertext: string; keyVersion: number }> {
    const keyVersion = this.current;
    const dek = randomBytes(32);

    const iv = randomBytes(12);
    const c = createCipheriv(AES, dek, iv);
    if (associatedData !== undefined) c.setAAD(Buffer.from(associatedData, "utf8"));
    const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
    const tag = c.getAuthTag();

    const div = randomBytes(12);
    const wc = createCipheriv(AES, this.kek(keyVersion), div);
    const wdek = Buffer.concat([wc.update(dek), wc.final()]);
    const dtag = wc.getAuthTag();

    const env: Envelope = {
      wdek: wdek.toString("base64url"), div: div.toString("base64url"), dtag: dtag.toString("base64url"),
      iv: iv.toString("base64url"), tag: tag.toString("base64url"), ct: ct.toString("base64url"),
      ...(associatedData !== undefined ? { aad: true as const } : {}),
    };
    return {
      ciphertext: Buffer.from(JSON.stringify(env), "utf8").toString("base64url"),
      keyVersion,
    };
  }

  async decrypt(ciphertext: string, keyVersion: number, associatedData?: string): Promise<string> {
    const env = JSON.parse(Buffer.from(ciphertext, "base64url").toString("utf8")) as Envelope;

    const wd = createDecipheriv(AES, this.kek(keyVersion), Buffer.from(env.div, "base64url"));
    wd.setAuthTag(Buffer.from(env.dtag, "base64url"));
    const dek = Buffer.concat([wd.update(Buffer.from(env.wdek, "base64url")), wd.final()]);

    const d = createDecipheriv(AES, dek, Buffer.from(env.iv, "base64url"));
    if (env.aad === true) {
      if (associatedData === undefined) throw new Error("associated data required");
      d.setAAD(Buffer.from(associatedData, "utf8"));
    }
    d.setAuthTag(Buffer.from(env.tag, "base64url"));
    const pt = Buffer.concat([d.update(Buffer.from(env.ct, "base64url")), d.final()]);
    return pt.toString("utf8");
  }
}

// The ONE KEK env loader. It lived in the worker's config with no API counterpart, and a KEK
// differing between hosts makes every credential row undecryptable on one of them; both hosts
// parse HERE and publish the same {@link KekEnvIdentity} so drift shows on `/health`. Contract:
// `TF_KEK_V1 … TF_KEK_Vn`, 64 hex chars each; versions CONTIGUOUS from 1 — a gap is rejected. The
// HIGHEST version is ACTIVE; older ones stay loaded; adding a version needs no migration.
// Correctness is not revocation: adding a version protects new writes only — a leaked key keeps
// opening untouched rows and backups; retiring a version means re-wrapping the envelopes, then
// removing it. Identical bytes in two versions are rejected at load. Empty counts as ABSENT. The
// `TF_KEK_V` prefix is RESERVED: any non-canonical name (`TF_KEK_VX`, `TF_KEK_V02`) is a hard
// boot failure — skipping it is the silent mid-rotation drift this loader exists to prevent.
//
// RETIRED VERSIONS. Removing a version once nothing references it is the step that takes a leaked
// key out of the hosts, and "contiguous from 1" refused it: a host holding only the second version
// did not boot.
// `TF_KEK_RETIRED=<n>` declares that every version up to n was re-wrapped off and removed (the
// re-wrap's census read nothing below the active version); the ring is then contiguous from n + 1.
// Every other rule stands, and the declaration is as strict as a key: it is a whole number of 1 or
// more, a retired version that is still SET refuses boot (the declaration and the environment
// disagree, and the leaked key would stay on the host), and a declaration with no key left refuses.
// Only the oldest versions retire — a floor, never a list — so a gap in the middle is still the
// missing version a row needs. The environment cannot say whether a stored row still names a
// retired version; the hosts ask their database at boot (`kekRetiredReferences`, packages/db).

/** The RESERVED prefix: every non-empty `TF_KEK_V*` must be a canonical version. */
const KEK_ENV_PREFIX = "TF_KEK_V";
/** `TF_KEK_V<n>`, n ≥ 1, no leading zeros. */
const KEK_ENV_RE = /^TF_KEK_V([1-9][0-9]*)$/;
const HEX_64 = /^[0-9a-fA-F]{64}$/;
/** Every version up to and including this one has left the host. Outside the reserved prefix. */
export const KEK_RETIRED_ENV = "TF_KEK_RETIRED";
/** A whole number of 1 or more, no leading zeros: the one spelling of a retired floor. */
const RETIRED_RE = /^[1-9][0-9]*$/;

/** What the environment holds: the loaded versions, and how many of the oldest were retired. */
interface KekRing {
  keks: Map<number, Buffer>;
  active: number;
  /** `TF_KEK_RETIRED`, or 0 when nothing is retired. The ring starts at this + 1. */
  retiredThrough: number;
}

/**
 * `TF_KEK_RETIRED` as a number, 0 when unset or empty. Refusals name the variable and never its value:
 * a boot failure reaches logs and `/health`, and a value is the one thing that must not.
 */
function readRetiredThrough(env: NodeJS.ProcessEnv): number {
  const raw = env[KEK_RETIRED_ENV];
  if (raw === undefined || raw.trim() === "") return 0;
  const digits = raw.trim();
  if (!RETIRED_RE.test(digits) || !Number.isSafeInteger(Number(digits))) {
    throw new Error(
      `${KEK_RETIRED_ENV} must be a whole number of 1 or more: the highest key version retired ` +
      "from this host, so the ring starts at the version after it",
    );
  }
  return Number(digits);
}

/**
 * Reject a non-canonical name under the reserved prefix, with the most specific
 * diagnosis available. The suggested spelling ECHOES THE RAW DIGITS: rendering it via
 * `String(Number(digits))` turned `TF_KEK_V999999999999999999999` into the advice
 * "write TF_KEK_V1e+21".
 */
function rejectReservedName(name: string): never {
  const rest = name.slice(KEK_ENV_PREFIX.length);
  if (/^\d+$/.test(rest)) {
    const stripped = rest.replace(/^0+/, "");
    if (stripped === "") throw new Error(`${name}: KEK versions start at 1`);
    throw new Error(
      `${name} is not a valid KEK version (write TF_KEK_V${stripped}, no leading zeros)`,
    );
  }
  throw new Error(
    `${name} is not a valid KEK version name: the TF_KEK_V prefix is RESERVED — ` +
    "use TF_KEK_V<n> (n >= 1, no leading zeros) or rename this variable. Ignoring it " +
    "would leave this host silently short of a KEK version mid-rotation",
  );
}

/**
 * Parse every `TF_KEK_V<n>` in `env` into version→KEK, with `TF_KEK_RETIRED`. Empty map ⇒ none
 * configured. Throws on a malformed name, a bad key, a gap in the version sequence, or a
 * declaration of retired versions the environment contradicts.
 */
function readKeks(env: NodeJS.ProcessEnv): KekRing {
  const retiredThrough = readRetiredThrough(env);
  const activeSetting = env.TF_KEK_ACTIVE_VERSION?.trim() ?? "";
  const keks = new Map<number, Buffer>();
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(KEK_ENV_PREFIX)) continue;                // a bare, un-versioned name is unrelated
    if (value === undefined || value.trim() === "") continue;      // "" ⇒ absent
    const m = KEK_ENV_RE.exec(name);
    if (!m) rejectReservedName(name);
    const digits = m[1]!;
    const version = Number(digits);
    if (!Number.isSafeInteger(version)) {
      throw new Error(
        `${name}: KEK version ${digits} is out of range (versions must be <= ${Number.MAX_SAFE_INTEGER})`,
      );
    }
    const hex = value.trim();
    if (!HEX_64.test(hex)) {
      throw new Error(`${name} must be 64 hex chars (a 32-byte AES-256 KEK)`);
    }
    keks.set(version, Buffer.from(hex, "hex"));
  }
  if (keks.size === 0) {
    if (retiredThrough > 0) {
      throw new Error(
        `${KEK_RETIRED_ENV}=${retiredThrough} is set and no ${KEK_ENV_PREFIX}<n> is: a ring whose every ` +
        `version is retired has no key to write under — set ${KEK_ENV_PREFIX}${retiredThrough + 1}`,
      );
    }
    if (activeSetting) throw new Error("TF_KEK_ACTIVE_VERSION must name a loaded KEK version");
    return { keks, active: 0, retiredThrough: 0 };
  }

  const versions = [...keks.keys()].sort((a, b) => a - b);
  const found = versions.map((v) => `V${v}`).join(", ");
  // A retired version that is still set: the declaration says the key left the host, and it did not.
  const stillSet = versions.filter((v) => v <= retiredThrough);
  if (stillSet.length > 0) {
    const names = stillSet.map((v) => `${KEK_ENV_PREFIX}${v}`).join(", ");
    throw new Error(
      `${names} ${stillSet.length === 1 ? "is" : "are"} set, but ${KEK_RETIRED_ENV}=${retiredThrough} retires ` +
      `every version up to V${retiredThrough}: remove ${names} from this host, or unset ` +
      `${KEK_RETIRED_ENV} to load ${stillSet.length === 1 ? "it" : "them"} again`,
    );
  }
  const first = retiredThrough + 1;
  for (let i = 0; i < versions.length; i++) {
    if (versions[i] === first + i) continue;
    const missing = `${KEK_ENV_PREFIX}${first + i}`;
    if (retiredThrough > 0) {
      throw new Error(
        `KEK versions must be contiguous from V${first} (${KEK_RETIRED_ENV}=${retiredThrough}): ` +
        `${missing} is missing (found ${found})`,
      );
    }
    // Only the OLDEST versions retire, so the way out is offered only when they are what is missing.
    const lowest = versions[0]!;
    const retiredWay = i === 0
      ? `. If every version below V${lowest} was retired after run-kek-rewrap read no stored secret ` +
        `below V${lowest}, declare it with ${KEK_RETIRED_ENV}=${lowest - 1}; otherwise put ${missing} back`
      : "";
    throw new Error(`KEK versions must be contiguous from 1: ${missing} is missing (found ${found})${retiredWay}`);
  }
  // Here as well as in the provider, so a host that only PUBLISHES its ring identity
  // (kekEnvIdentity never constructs a provider) fails closed on a duplicated ring too.
  assertDistinctKekBytes(keks);
  const active = activeSetting === "" ? versions.at(-1)! : Number(activeSetting);
  if ((activeSetting !== "" && !RETIRED_RE.test(activeSetting)) || !keks.has(active)) {
    throw new Error("TF_KEK_ACTIVE_VERSION must name a loaded KEK version");
  }
  return { keks, active, retiredThrough };
}

/** Non-secret fingerprint of ONE KEK: the first 8 hex of SHA-256(KEK). */
export function kekFingerprint(kek: Buffer): string {
  return createHash("sha256").update(kek).digest("hex").slice(0, 8);
}

/** Domain separator so a ring digest can never collide with a bare-key digest. */
const KEK_RING_DOMAIN = "tf-kek-ring/1\n";

/**
 * Fingerprint of a WHOLE versioned key ring — the value two hosts compare. Construction, stable
 * and independent of env enumeration order: SHA-256 over `"tf-kek-ring/1\n"` plus
 * `${version}:${lowercase-hex}\n` in ascending version order, first 8 hex chars. It fingerprints
 * the RING, not the active key, and that is the point: the previous active-only fingerprint could
 * not see the drift it existed to detect — `{1=A, 2=B}` and `{1=C, 2=B}` published the same value
 * while neither host could decrypt the other's `key_version = 1` rows. The version number beside
 * each key also separates `{1=A}` from `{1=A, 2=A}` — a ring the loader now refuses, kept
 * version-qualified so the property holds for a map the loader never saw.
 */
export function kekRingFingerprint(keks: ReadonlyMap<number, Buffer> | Record<number, Buffer>): string {
  const entries: Array<[number, Buffer]> = keks instanceof Map
    ? [...keks.entries()]
    : Object.entries(keks as Record<number, Buffer>).map(([v, k]) => [Number(v), k]);
  if (entries.length === 0) throw new Error("kekRingFingerprint requires at least one KEK");
  entries.sort((a, b) => a[0] - b[0]);
  const h = createHash("sha256").update(KEK_RING_DOMAIN, "ascii");
  for (const [v, k] of entries) h.update(`${v}:${k.toString("hex")}\n`, "ascii");
  return h.digest("hex").slice(0, 8);
}

/**
 * What a host publishes about its KEK material — comparable, never revealing.
 *
 * All THREE fields must match between the API host and the worker host. `fingerprint`
 * alone is not enough on its own for a human reading two JSON blobs, and `active`
 * alone is not enough either: a mismatch in `active` means the two hosts write rows
 * under different `key_version` values, and a mismatch in `fingerprint` means at least
 * one loaded version differs in bytes. The sync worker publishes this from `/health`; the API
 * host renders the SAME object from the same function.
 */
export interface KekEnvIdentity {
  /** The version new secrets are encrypted under. */
  active: number;
  count: number;
  /** The newest loaded key when it is staged for a later activation. */
  loadedThrough?: number;
  /** {@link kekRingFingerprint} of EVERY loaded version, not just the active one. */
  fingerprint: string;
}

/**
 * Build the process's {@link KeyProvider} from `TF_KEK_V1…Vn`. **Throws** when none
 * is configured — a host that needs to decrypt mailbox credentials and has no KEK
 * must fail at boot, not at the first mailbox.
 */
export function keyProviderFromEnv(env: NodeJS.ProcessEnv = process.env): KeyProvider {
  const { keks, active } = readKeks(env);
  if (keks.size === 0) {
    throw new Error("no KEK configured: set TF_KEK_V1 (64 hex chars = a 32-byte AES-256 KEK)");
  }
  return new StaticKeyProvider(Object.fromEntries(keks), active);
}

/**
 * {@link keyProviderFromEnv} for hosts that legitimately run without KEK material
 * (tests, and the worker's injected-provider path): `undefined` when NO `TF_KEK_V*`
 * is set at all. A PRESENT-but-malformed KEK still throws — silently degrading that
 * to "no KEK" is how a typo becomes an outage. So does a `TF_KEK_RETIRED` with no key.
 */
export function keyProviderFromEnvOptional(env: NodeJS.ProcessEnv = process.env): KeyProvider | undefined {
  const { keks, active } = readKeks(env);
  return keks.size === 0 ? undefined : new StaticKeyProvider(Object.fromEntries(keks), active);
}

/**
 * The host's {@link KekEnvIdentity}, or `undefined` when no `TF_KEK_V*` is configured.
 * This is the object BOTH hosts publish verbatim — see {@link KekEnvIdentity}.
 */
export function kekEnvIdentity(env: NodeJS.ProcessEnv = process.env): KekEnvIdentity | undefined {
  const { keks, active } = readKeks(env);
  if (keks.size === 0) return undefined;
  const highest = Math.max(...keks.keys());
  return {
    active,
    count: keks.size,
    ...(highest === active ? {} : { loadedThrough: highest }),
    fingerprint: kekRingFingerprint(keks),
  };
}

/**
 * `TF_KEK_RETIRED` as the ring loader reads it: every version at or below this one left the host,
 * 0 when none did. It validates the whole ring, so it throws exactly where {@link keyProviderFromEnv}
 * would. A host that reads a non-zero value asks its database at boot whether a stored secret still
 * names one of those versions (`kekRetiredReferences` in packages/db) and refuses to serve while one
 * does, because a key it no longer holds cannot open that secret.
 */
export function kekRetiredThroughFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  return readKeks(env).retiredThrough;
}

/**
 * The comparable KEK fingerprint for `/health` — of the WHOLE ring
 * ({@link kekRingFingerprint}), so a host missing a rotated key OR carrying a
 * different historical key reports a DIFFERENT value. Publish it next to
 * `active`/`count` (see {@link kekEnvIdentity}); the fingerprint on its own does not
 * tell an operator WHICH version new writes land under.
 */
export function kekFingerprintFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return kekEnvIdentity(env)?.fingerprint;
}
