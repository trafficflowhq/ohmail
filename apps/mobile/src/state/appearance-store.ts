/**
 * THE APPEARANCE THIS PHONE KEEPS — light/dark preference and face pin, in ONE record.
 *
 * Both were in memory, so a relaunch returned the scheme to Auto and dropped the pin. One key
 * and one record: persisting one without the other is an incoherence. No pre-paint stamp to
 * protect on a phone, so the boot read is an ordinary async read. The ORDERING lives here, not
 * in the provider, because this workspace has no React Native renderer; the rule it enforces is
 * that a boot read resolving AFTER a press must not publish the pre-press value.
 */
import { monoPaletteOf } from "@ohmail/tokens/mono-palettes";
import { faceOf, type FaceName } from "../theme/face";
import type { SecureKV } from "./servers";

/** Light, dark, or what the system says. */
export type ThemePref = "system" | "light" | "dark";

/** One keystore row, holding both axes. The name is the pair, not either half. */
export const APPEARANCE_KEY = "ohmail.appearance";
/** A palette of mono's, by its slug in `@ohmail/tokens/mono-palettes`; null is Standard. */
export type MonoPaletteSlug = string;

/** What that row holds. */
export interface StoredAppearance {
  themePref: ThemePref;
  facePin: FaceName | null;
  palette: MonoPaletteSlug | null;
  faceOnlyHere?: true;
}

export const DEFAULT_APPEARANCE: StoredAppearance = { themePref: "system", facePin: null, palette: null };

const isPref = (v: unknown): v is ThemePref => v === "system" || v === "light" || v === "dark";

/**
 * Read the row, or `null` for anything that is not one. A row whose HALVES are unreadable is
 * still a row — an unknown scheme falls to Auto and an unknown face to "no pin", which is what
 * this phone would have shown anyway; only unparseable text is no row at all.
 */
export function decodeAppearance(raw: string | null): StoredAppearance | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const row = parsed as Record<string, unknown>;
  // A pin stored under the look's former name reads as Mono; the next write stores "mono".
  const facePin = faceOf(row.facePin);
  // mono's palette, kept on this device beside the look; a slug this build does not carry reads as Standard.
  const palette = monoPaletteOf(row.palette);
  return {
    themePref: isPref(row.themePref) ? row.themePref : "system",
    facePin,
    palette,
    ...(facePin !== null && row.faceOnlyHere === true ? { faceOnlyHere: true as const } : {}),
  };
}

export const encodeAppearance = (value: StoredAppearance): string => JSON.stringify(value);

export interface AppearanceStore {
  /** Read the stored row and publish it — unless a press got there first. */
  boot: () => Promise<void>;
  setTheme: (pref: ThemePref) => void;
  setFacePin: (face: FaceName | null, onlyHere?: boolean) => void;
  setPalette: (palette: MonoPaletteSlug | null) => void;
  /** Stop publishing: a boot read still in flight finishes its keystore work and says nothing. */
  dispose: () => void;
}

/**
 * The store's whole machine. `apply` publishes a record (the provider's two setters);
 * `kv` absent means nothing is persisted and the choice holds for the session — the bare
 * component render a unit test does, named rather than silently failing.
 */
export function appearanceStore(
  kv: SecureKV | undefined,
  apply: (next: StoredAppearance) => void,
): AppearanceStore {
  let live: StoredAppearance = { ...DEFAULT_APPEARANCE };
  let chosen = false;
  let dropped = false;

  /* One writer, both axes, always from the LIVE record — a write of one axis that carried a
     stale copy of the other is how a pair drifts apart. A refused keystore leaves the in-memory
     choice standing: the phone has no notice for this, and a thrown write would take the press
     down with it. */
  const persist = (): void => {
    void kv?.set(APPEARANCE_KEY, encodeAppearance(live)).catch(() => {});
  };
  const publish = (next: StoredAppearance): void => {
    live = next;
    if (!dropped) apply(next);
  };

  return {
    boot: async () => {
      let raw: string | null = null;
      try {
        raw = (await kv?.get(APPEARANCE_KEY)) ?? null;
      } catch {
        raw = null; // an unreadable keystore is "no stored appearance", never a crash at launch
      }
      const stored = decodeAppearance(raw);
      if (stored === null || chosen || dropped) return;
      publish(stored);
    },
    setTheme: (pref) => {
      chosen = true;
      publish({ ...live, themePref: pref });
      persist();
    },
    setFacePin: (face, onlyHere) => {
      chosen = true;
      publish({
        themePref: live.themePref, facePin: face, palette: live.palette,
        ...(face !== null && onlyHere ? { faceOnlyHere: true } : {}),
      });
      persist();
    },
    setPalette: (palette) => {
      chosen = true;
      publish({ ...live, palette });
      persist();
    },
    dispose: () => {
      dropped = true;
    },
  };
}
