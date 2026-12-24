import { createHmac } from "node:crypto";
interface ThrottleKeyProvider {
  deriveSubkey(info: string): Buffer;
}

/** The HKDF `info` of the throttle keyer's subkey. Renaming it resets every counter once. */
export const THROTTLE_SUBKEY_INFO = "ohmail auth-throttle v1";

/**
 * THE ONE SPELLING OF A THROTTLE KEY THAT NAMES A PERSON OR A CLIENT. A typed address, a mail
 * recipient and a client IP are stored only as a keyed hash: HMAC-SHA256 under a subkey of the
 * deployment's KEK, 32 HEX characters. Hex, because a key is matched by `LIKE '<prefix><hash>:%'`
 * at erasure and base64url carries `_`, a LIKE wildcard. The subkey is derived on first use, so a
 * host whose KEK is broken boots and answers `/health`, and refuses a sign-in rather than counting
 * it in the clear.
 */
export interface ThrottleKeys {
  /**
   * A sign-in address or a mail recipient, normalized (trimmed, lowercased) by the caller —
   * `normalizeRecipient` does the same, so one address is one key for both.
   */
  address(email: string): string;
  /**
   * A client identity — the trusted client IP; `""` is one bucket for callers the host cannot
   * identify, and takes no lock: the password lock never keys on it (`AuthService.passwordKeys`).
   */
  client(ip: string): string;
  staffFactor(id: string): string;
  /**
   * A desktop approval's network key: the address unit it was asked from (`addressUnitOf`), salted
   * by the request's id, so two requests from one address, and a request and its client key, are
   * not linkable. No throttle row carries it.
   */
  approvalNetwork(requestId: string, unit: string): string;
  approvalTotp(requestId: string, sessionId: string): string;
  approvalCode(requestId: string, sessionId: string, nonce: string): string;
  approvalLaunch(requestId: string, origin: string, expiresAt: string): string;
}

export function throttleKeys(keyProvider: ThrottleKeyProvider): ThrottleKeys {
  let subkey: Buffer | null = null;
  const mac = (kind: string, value: string): string => {
    subkey ??= keyProvider.deriveSubkey(THROTTLE_SUBKEY_INFO);
    return createHmac("sha256", subkey).update(JSON.stringify([kind, value])).digest("hex").slice(0, 32);
  };
  return {
    address: (email) => mac("address", email), client: (ip) => mac("client", ip),
    staffFactor: (id) => mac("staff-factor", id),
    approvalNetwork: (requestId, unit) => mac("approval-network", `${requestId} ${unit}`),
    approvalTotp: (requestId, sessionId) => mac("approval-totp", `${requestId} ${sessionId}`),
    approvalCode: (requestId, sessionId, nonce) => {
      const digest = mac("approval-code", JSON.stringify([requestId, sessionId, nonce]));
      return String(100000 + Number.parseInt(digest.slice(0, 12), 16) % 900000);
    },
    approvalLaunch: (requestId, origin, expiresAt) => mac("approval-launch", `${requestId} ${origin} ${expiresAt}`),
  };
}

/** One keyer per provider, so the subkey is derived once per process and not per request. */
const byProvider = new WeakMap<ThrottleKeyProvider, ThrottleKeys>();
export function throttleKeysFor(keyProvider: ThrottleKeyProvider): ThrottleKeys {
  let keys = byProvider.get(keyProvider);
  if (!keys) { keys = throttleKeys(keyProvider); byProvider.set(keyProvider, keys); }
  return keys;
}

/** The same address-key vocabulary under a specific loaded KEK version. */
export function throttleKeysForVersion(
  keyProvider: ThrottleKeyProvider & { deriveSubkeyForVersion?: (version: number, info: string) => Buffer },
  version: number,
): ThrottleKeys {
  if (keyProvider.deriveSubkeyForVersion === undefined) {
    if (version !== 1) throw new Error(`key version ${version} is unavailable for keyed identifiers`);
    return throttleKeysFor(keyProvider);
  }
  return throttleKeys({ deriveSubkey: (info) => keyProvider.deriveSubkeyForVersion!(version, info) });
}

/** Key prefixes. Every key naming an address is `<prefix><address hash>…`; the rest name a user id. */
export const THROTTLE_PREFIX = {
  /** The hard lock, per (address, client): `pw:<hA>:<hC>`. */
  password: "pw:",
  /** The per-address ceiling over every client: `pwa:<hA>`. */
  addressCeiling: "pwa:",
  clientFailures: "pwc:",
  /** A client that completed a sign-in to the address: `known:<hA>:<hC>`. An app that signed itself out: `known:<hA>:<its marker>`. */
  knownClient: "known:",
  /** Second-factor refusals, per user, 15 min: `user:<id>`. */
  user: "user:",
  /** Pre-session second-factor refusals, per user, 24 h: `factor-day:<id>`. */
  factorDay: "factor-day:",
  /** The once-per-day notice an account is owed: `notice:<kind>:<id>`. */
  notice: "notice:",
} as const;
