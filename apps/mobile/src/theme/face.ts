/**
 * The appearance face on a phone — paper / mono, and which scope wins. A second appearance
 * dimension, orthogonal to light/dark (MONO-PLAN.md §3a): light/dark decides which
 * palette, the face decides which SET of palettes, radii, lifts and easings (`./mono.ts`).
 * Pure and renderer-free, driven by `test/mono-face.test.ts`. Resolution: (1) `pin` — this
 * device's pin, which outranks the account (signed in, a pin retires once the account holds a
 * look, `state/face-scope.ts`, so there it is only a press not yet stored); (2) `account` — `GET /consent`'s `themeFace`, where `null` means "no
 * preference", never "paper"; (3) `paper`. Deliberately no device-detection arm: the web's
 * Linux default would flip every Android phone (a Linux kernel) to a face nobody asked for. On a phone the face is opt-in only.
 */

/** The appearance face — `paper` is today's look, `mono` the tiling one. */
export type FaceName = "paper" | "mono";

/** Paper is the resting face: absence of every input reads as paper, never as unknown. */
export const DEFAULT_FACE: FaceName = "paper";

/** The look's former name, as older builds stored and sent it: read as Mono, never written. */
export const LEGACY_MONO_FACE = "ohmarchy";

/** The wire's `themeFace`, kept only if it names a face this build has (the former name read as Mono). */
export function faceOf(raw: unknown): FaceName | null {
  if (raw === LEGACY_MONO_FACE) return "mono";
  return raw === "paper" || raw === "mono" ? raw : null;
}

/**
 * Device pin, then account, then paper — see the header for why there is no third arm.
 *
 * Both inputs are `FaceName | null`, and `null` is "no choice at this scope" in both cases.
 */
export function resolveFace(pin: FaceName | null, account: FaceName | null): FaceName {
  return pin ?? account ?? DEFAULT_FACE;
}

/**
 * Does the ACCOUNT govern this device's face right now? The scope line renders this, and
 * "Applies on all your devices" may only be claimed when it is true.
 *
 * Both halves are required, exactly as the webapp's `FaceRow` requires them: the account's
 * stored answer must be the face actually on screen AND no device pin may outrank it. A pin
 * equal to the account's value still pins — an account change made elsewhere would not reach
 * here — so it keeps the apply-all affordance rather than normalising the redundancy away.
 */
export function accountGovernsFace(
  face: FaceName,
  pin: FaceName | null,
  account: FaceName | null,
): boolean {
  return account === face && pin === null;
}

/**
 * May the "apply on all devices" affordance be offered at all? Two conditions, and the first
 * is the one a first draft gets wrong: `account` is `null` both when the account has no
 * preference and when nobody has asked yet, and a write must not treat those alike — with no
 * device pin the control shows paper, so a press before the account's face was read would
 * PATCH paper over a mono the account really holds. `accountKnown` is "an answer has been
 * adopted this session" — the webapp's `themeFaceKnown`, gating the same affordance. The
 * second is {@link accountGovernsFace}: nothing to offer when the account already governs this
 * device. A withheld affordance is drawn nowhere, never disabled.
 */
export function accountWideOffered(
  accountKnown: boolean,
  face: FaceName,
  pin: FaceName | null,
  account: FaceName | null,
): boolean {
  return accountKnown && !accountGovernsFace(face, pin, account);
}

/** Teaching intensity — the contract's one JS-visible switch: 0 (paper, calm) / 1 (mono). */
export function teachOf(face: FaceName): 0 | 1 {
  return face === "mono" ? 1 : 0;
}
