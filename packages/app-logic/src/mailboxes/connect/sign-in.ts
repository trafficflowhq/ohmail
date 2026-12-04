/**
 * A PROVIDER'S OWN SIGN-IN, as the form reads it. Which tile signs in is a row of data, and whether it does here is
 * what the shell answered: unread is shut.
 */
import type { SignInDoor, SignInGate, SignInProvider, SignInWays } from "./types.js";

/** The provider whose sign-in connects a tile, by the tile's id. Another provider is another row. */
export const SIGN_IN_OF_PRESET: Readonly<Record<string, SignInProvider>> = Object.freeze({
  microsoft: "microsoft",
  gmail: "google",
});

/** The tile a sign-in's return is about. */
export const PRESET_OF_SIGN_IN: Readonly<Record<SignInProvider, string>> = Object.freeze({
  microsoft: "microsoft",
  google: "gmail",
});

const SHUT: SignInDoor = Object.freeze({ redirect: false, device: false });

/**
 * THE TILES WHOSE PASSWORD WAY COMES FIRST: their own sign-in stands below it, as the second way. Gmail's App Password
 * is the way for everyone; Google's sign-in is limited where the server says so (`SignInDoor.gate`).
 */
export const PASSWORD_FIRST: ReadonlySet<string> = new Set(["gmail"]);

/**
 * The provider's own sign-in under a new connection's password fields, where the tile's provider runs one here: who
 * may start it (`open`, `paid_plan`, `admin_required` or `full`), or `null` where it is not run here at all.
 */
export function newSignInGate(preset: string | null, ways: SignInWays): SignInGate | null {
  const provider =
    preset === null || !Object.hasOwn(SIGN_IN_OF_PRESET, preset) ? undefined : SIGN_IN_OF_PRESET[preset];
  if (provider === undefined) return null;
  const door = doorOf(ways, provider);
  return door.redirect ? (door.gate ?? "open") : null;
}

/** Every door shut: what a form holds until the shell's answer is read, and whenever it could not be. */
export const WAYS_SHUT: SignInWays = Object.freeze({ microsoft: SHUT, google: SHUT });

/** One provider's door as the shell answered it; a provider it did not name is shut. */
export function doorOf(ways: SignInWays, provider: SignInProvider): SignInDoor {
  return ways[provider] ?? SHUT;
}

/**
 * HOW A TILE CONNECTS HERE: by the provider's redirect, by a code typed at the provider (only where the shell runs
 * that ceremony from this form), or by a password. The password fields are the second way on a tile that signs in,
 * taken by an explicit press (`secondWay`).
 */
export function wayOf(
  preset: string | null,
  ways: SignInWays,
  runsCode: boolean,
  secondWay: boolean,
): { readonly provider: SignInProvider; readonly by: "redirect" | "code" } | null {
  const provider =
    preset === null || !Object.hasOwn(SIGN_IN_OF_PRESET, preset) ? undefined : SIGN_IN_OF_PRESET[preset];
  if (provider === undefined || secondWay) return null;
  const door = doorOf(ways, provider);
  if (door.redirect === true) return { provider, by: "redirect" };
  return door.device === true && runsCode ? { provider, by: "code" } : null;
}

/**
 * A NEW CONNECTION'S WAYS IN: how the tile connects (`way`, null for the password fields), the tile's own sign-in
 * under the password fields where the password way is taken (`instead`: what a refused password is answered by, and
 * only where a new one may start here), and who may start it (`gate`, drawn under the fields). A password-first tile
 * (Gmail) starts on the password as if it had been chosen.
 */
export function newWaysOf(
  preset: string | null,
  ways: SignInWays,
  runsCode: boolean,
  choseAppSecret: boolean,
  choice: "password" | "provider" | null = null,
): {
  readonly way: ReturnType<typeof wayOf>;
  readonly instead: ReturnType<typeof wayOf>;
  readonly gate: SignInGate | null;
} {
  const byPassword =
    choice === "provider" ? false : choseAppSecret || (preset !== null && PASSWORD_FIRST.has(preset));
  const gate = newSignInGate(preset, ways);
  const open = gate === null || gate === "open";
  return {
    way: wayOf(preset, ways, runsCode, byPassword),
    instead: byPassword && open ? wayOf(preset, ways, runsCode, false) : null,
    gate: byPassword ? gate : null,
  };
}

/** The provider's ceremony by code exists on this server, and this form does not run it: it is offered elsewhere. */
export function codeElsewhere(preset: string | null, ways: SignInWays, runsCode: boolean): boolean {
  const provider =
    preset === null || !Object.hasOwn(SIGN_IN_OF_PRESET, preset) ? undefined : SIGN_IN_OF_PRESET[preset];
  if (provider === undefined) return false;
  const door = doorOf(ways, provider);
  return !door.redirect && door.device && !runsCode;
}

const DEVICE_FAILURE_KEYS = {
  oauth_device_unconfigured: "device_unconfigured",
  oauth_device_state_invalid: "device_state_invalid",
  upstream_unavailable: "device_start_unavailable",
  forbidden: "device_not_allowed",
  oauth_no_refresh_token: "device_no_refresh_token",
  oauth_no_address: "device_no_address",
} as const;

/** The device flow carries only refusal codes this client can interpret. */
export function deviceSignInRefusalCode(code: unknown): keyof typeof DEVICE_FAILURE_KEYS | null {
  return typeof code === "string" && Object.hasOwn(DEVICE_FAILURE_KEYS, code)
    ? (code as keyof typeof DEVICE_FAILURE_KEYS)
    : null;
}

/** Device failures can echo the code somebody is meant to type at Microsoft. Use catalogue copy only. */
export function deviceSignInFailureKey(code: unknown, retrying = false): string {
  const known = deviceSignInRefusalCode(code);
  if (retrying && (known === null || known === "upstream_unavailable")) return "device_poll_retry";
  return known === null ? "oauth_consent_failed" : DEVICE_FAILURE_KEYS[known];
}

/** The floor under a poll of a sign-in by code. The server's own pace is never undercut. */
export const POLL_FLOOR_MS = 5_000;

/** How long a shell waits before the next poll: the server's word, and never under the floor. */
export function pollDelay(retryAfterMs: number): number {
  return Math.max(POLL_FLOOR_MS, Number.isFinite(retryAfterMs) ? retryAfterMs : 0);
}
