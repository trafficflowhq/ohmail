/**
 * The Blanc colour scheme for React Native — one palette per appearance. Every value is the
 * verbatim OKLCH from `packages/tokens/src/tokens.ts`, run through `oklch.ts`. The trailing
 * `//` on each line records the sRGB hex it resolves to, so a reviewer can eyeball fidelity
 * across platforms without running a converter — `test/theme.test.ts` fails if any drifts.
 *
 *   TOKEN                     OKLCH (L C H / a)              -> sRGB hex
 *   ─────────────────────────────────────────────────────────────────────
 */
import { DEFAULT_FACE, type FaceName } from "./face";
import { css, oklch, type Oklch } from "./oklch";
import { monoPalettes } from "./mono";
import { MONO_PALETTE_SETS } from "@ohmail/tokens/mono-palette-sets";

export type SchemeName = "light" | "dark";

/**
 * The ten tag hues the web paints, in the tokens' wheel order (`@ohmail/tokens` `color.tag`,
 * which the web's `TAG_HUES` equals). A tag stores its hue as one of these names; anything else
 * paints moss, the web's `hueOf` clamp — `test/tags-shown.test.ts` holds the list to the tokens.
 */
export const TAG_HUES = [
  "rosewood", "ochre", "olive", "moss", "verdigris", "denim", "indigo", "iris", "mulberry", "heather",
] as const;
export type TagHueName = (typeof TAG_HUES)[number];

/** A stored hue as one this palette paints — moss for a name off the list. */
export function tagHueOf(hue: string): TagHueName {
  return (TAG_HUES as readonly string[]).includes(hue) ? (hue as TagHueName) : "moss";
}

/** One tag hue: chip ink + translucent chip background. */
export interface TagPalette {
  readonly ink: string;
  readonly bg: string;
}

export interface Palette {
  readonly scheme: SchemeName;
  readonly canvas: string;
  readonly panel: string;
  readonly float: string;
  readonly ink: string;
  readonly ink2: string;
  readonly ink3: string;
  readonly hair: string;
  readonly hairSoft: string;
  readonly tint: string;
  readonly tint2: string;
  readonly accent: string;
  readonly accentInk: string;
  readonly accentSoft: string;
  readonly accentHair: string;
  readonly onAccent: string;
  readonly scrim: string;
  /** An unread message's panel in the reader (`--unread-wash`). */
  readonly unreadWash: string;
  /** A read square's opacity, and the account's own (hollow) square's (`--mark-read`, `--mark-mine`). */
  readonly markRead: number;
  readonly markMine: number;
  /** The flying menu's material — a translucent float the canvas shows through (glass pill). */
  readonly glass: string;
  /** The glass pill's 1px inset border. */
  readonly glassBrd: string;
  /** The same wash where no blur mounts (Android): nearly opaque, so text under a pill reads as a tone. */
  readonly glassFlat: string;
  readonly tag: Readonly<Record<TagHueName, TagPalette>>;
}

/** The authored OKLCH, kept so tests can re-derive rather than trust a string. */
export const authored: Record<SchemeName, Record<string, Oklch>> = {
  light: {
    canvas: oklch(0.985, 0.002, 85), //                #fbfaf9  page canvas, a hair off white
    panel: oklch(1, 0, 0), //                          #ffffff  resting panel surface
    float: oklch(1, 0, 0), //                          #ffffff  floating surface (dock, sheet, reader)
    ink: oklch(0.245, 0.012, 60), //                   #251f1b  primary text
    ink2: oklch(0.42, 0.015, 60), //                   #534b45  secondary text
    ink3: oklch(0.47, 0.016, 62), //                   #625952  tertiary text (meta, hints)
    hair: oklch(0.3, 0.02, 60, 0.16), //               #362c24 @.16  functional hairline
    hairSoft: oklch(0.3, 0.02, 60, 0.09), //           #362c24 @.09  dividers, waterline
    tint: oklch(0.5, 0.05, 60, 0.05), //               #795d46 @.05  pressed / resting wash
    tint2: oklch(0.5, 0.05, 60, 0.09), //              #795d46 @.09  segmented track, badges
    accent: oklch(0.51, 0.135, 42), //                 #a3461c  burnt sienna — primary actions
    accentInk: oklch(0.47, 0.125, 42), //              #923d17  accent tuned for text on surfaces
    accentSoft: oklch(0.6, 0.13, 45, 0.09), //         #be6438 @.09  AI chips, doorbell, protected block
    accentHair: oklch(0.55, 0.13, 45, 0.38), //        #ae5528 @.38  accent ring (AI preselect, focus)
    onAccent: oklch(0.995, 0.004, 85), //              #fffdfa  text/icon on solid accent
    scrim: oklch(0.985, 0.003, 90, 0.74), //           #fbfaf8 @.74  overlay scrim
    tagMossInk: oklch(0.43, 0.07, 150), //             #325b3b  Pottery Project ink
    tagMossBg: oklch(0.55, 0.08, 150, 0.11), //        #4e7f58 @.11
    tagOchreInk: oklch(0.45, 0.09, 78), //             #704e09  Paperwork ink
    tagOchreBg: oklch(0.6, 0.1, 78, 0.14), //          #a17833 @.14
    tagRosewoodInk: oklch(0.45, 0.1, 25), //           #843c38  Adventures ink
    tagRosewoodBg: oklch(0.55, 0.1, 25, 0.11), //      #a45953 @.11
  },
  dark: {
    canvas: oklch(0.152, 0.008, 55), //                #0e0b08  deep warm near-black canvas
    panel: oklch(0.208, 0.01, 55), //                  #1c1714  resting panel (one step up)
    float: oklch(0.25, 0.012, 55), //                  #26201c  floating surface (two steps up)
    ink: oklch(0.932, 0.007, 80), //                   #ebe8e3  primary text
    ink2: oklch(0.72, 0.012, 70), //                   #aaa39d  secondary text
    ink3: oklch(0.63, 0.014, 68), //                   #8f8880  tertiary text
    hair: oklch(0.95, 0.012, 80, 0.14), //             #f3eee6 @.14  functional hairline
    hairSoft: oklch(0.95, 0.012, 80, 0.08), //         #f3eee6 @.08  dividers, waterline
    tint: oklch(0.95, 0.03, 70, 0.05), //              #fcecd9 @.05  pressed wash
    tint2: oklch(0.95, 0.03, 70, 0.09), //             #fcecd9 @.09  segmented track, badges
    accent: oklch(0.75, 0.115, 55), //                 #e69a64  warm sienna, lifted for dark
    accentInk: oklch(0.78, 0.105, 58), //              #eaa672  accent text on dark surfaces
    accentSoft: oklch(0.75, 0.115, 55, 0.12), //       #e69a64 @.12
    accentHair: oklch(0.75, 0.115, 55, 0.42), //       #e69a64 @.42
    onAccent: oklch(0.19, 0.035, 50), //               #200f05  dark ink on the lifted accent
    scrim: oklch(0.11, 0.008, 55, 0.76), //            #060403 @.76
    tagMossInk: oklch(0.8, 0.07, 150), //              #9ecba6
    tagMossBg: oklch(0.75, 0.08, 150, 0.14), //        #8abd93 @.14
    tagOchreInk: oklch(0.82, 0.09, 80), //             #e3be80
    tagOchreBg: oklch(0.78, 0.1, 80, 0.15), //         #d9b06b @.15
    tagRosewoodInk: oklch(0.8, 0.08, 25), //           #edaaa4
    tagRosewoodBg: oklch(0.72, 0.1, 25, 0.15), //      #dc8c85 @.15
  },
};

/**
 * The glass pair — authored in the foldable prototype (`ohmail-foldable-prototype.html` v4,
 * 2026-09-19: `--glass`/`--glass-brd`), not in `@ohmail/tokens` or Palette.swift, so it lives
 * beside `authored` rather than inside it: the fidelity tests pin `authored` to those two
 * sources and this pair's source is the prototype. One shape per scheme, converted by the
 * same `css()` as everything else.
 */
export const glassAuthored: Record<SchemeName, { glass: Oklch; brd: Oklch; flat: Oklch }> = {
  light: { glass: oklch(0.995, 0.003, 87, 0.8), brd: oklch(0.3, 0.02, 60, 0.1), flat: oklch(0.995, 0.003, 87, 0.94) },
  dark: { glass: oklch(0.255, 0.012, 55, 0.78), brd: oklch(0.95, 0.012, 80, 0.1), flat: oklch(0.255, 0.012, 55, 0.94) },
};

/**
 * The thread-read tint and squares, verbatim from `@ohmail/tokens` (`color[scheme].unreadWash`,
 * `threadMark`): beside `authored`, whose sources do not carry them.
 */
export const threadReadAuthored: Record<SchemeName, { wash: Oklch; read: number; mine: number }> = {
  light: { wash: oklch(0.955, 0.022, 42), read: 0.46, mine: 0.66 }, //   #feece5
  dark: { wash: oklch(0.277, 0.025, 56), read: 0.42, mine: 0.62 }, //    #32251c
};

/**
 * The seven tag hues past the prototype's three, verbatim from `@ohmail/tokens` (the macOS
 * palette carries only three, so they live beside `authored`, which the fidelity tests pin to
 * both sources; `test/tags-shown.test.ts` pins these to the tokens alone).
 */
export const wheelAuthored: Record<SchemeName, Record<Exclude<TagHueName, "moss" | "ochre" | "rosewood">, { ink: Oklch; bg: Oklch }>> = {
  light: {
    olive: { ink: oklch(0.44, 0.075, 112), bg: oklch(0.57, 0.085, 112, 0.12) }, //     #545621 · #787c3e
    verdigris: { ink: oklch(0.44, 0.075, 182), bg: oklch(0.57, 0.085, 182, 0.12) }, // #0d6056 · #30887b
    denim: { ink: oklch(0.44, 0.075, 214), bg: oklch(0.57, 0.09, 214, 0.12) }, //      #085d6c · #248598
    indigo: { ink: oklch(0.44, 0.095, 250), bg: oklch(0.57, 0.1, 250, 0.12) }, //      #235585 · #467bb0
    iris: { ink: oklch(0.44, 0.095, 288), bg: oklch(0.57, 0.1, 288, 0.12) }, //        #514984 · #756daf
    mulberry: { ink: oklch(0.44, 0.095, 320), bg: oklch(0.57, 0.1, 320, 0.12) }, //    #694073 · #91639c
    heather: { ink: oklch(0.44, 0.09, 352), bg: oklch(0.57, 0.1, 352, 0.12) }, //      #773c58 · #a45d7e
  },
  dark: {
    olive: { ink: oklch(0.81, 0.075, 112), bg: oklch(0.75, 0.085, 112, 0.15) }, //     #c2c68e · #afb474
    verdigris: { ink: oklch(0.81, 0.075, 182), bg: oklch(0.75, 0.085, 182, 0.15) }, // #89d1c4 · #6cc0b2
    denim: { ink: oklch(0.81, 0.08, 214), bg: oklch(0.75, 0.09, 214, 0.15) }, //       #82cfe1 · #64bdd1
    indigo: { ink: oklch(0.81, 0.09, 250), bg: oklch(0.75, 0.1, 250, 0.15) }, //       #94c6f9 · #7cb3eb
    iris: { ink: oklch(0.81, 0.09, 288), bg: oklch(0.75, 0.1, 288, 0.15) }, //         #bdb8f8 · #aaa4ea
    mulberry: { ink: oklch(0.81, 0.09, 320), bg: oklch(0.75, 0.1, 320, 0.15) }, //     #dbaee5 · #ca99d6
    heather: { ink: oklch(0.81, 0.085, 352), bg: oklch(0.75, 0.095, 352, 0.15) }, //   #edabc7 · #dd95b4
  },
};

function build(scheme: SchemeName): Palette {
  const a = authored[scheme];
  return {
    scheme,
    canvas: css(a.canvas),
    panel: css(a.panel),
    float: css(a.float),
    ink: css(a.ink),
    ink2: css(a.ink2),
    ink3: css(a.ink3),
    hair: css(a.hair),
    hairSoft: css(a.hairSoft),
    tint: css(a.tint),
    tint2: css(a.tint2),
    accent: css(a.accent),
    accentInk: css(a.accentInk),
    accentSoft: css(a.accentSoft),
    accentHair: css(a.accentHair),
    onAccent: css(a.onAccent),
    scrim: css(a.scrim),
    unreadWash: css(threadReadAuthored[scheme].wash),
    markRead: threadReadAuthored[scheme].read,
    markMine: threadReadAuthored[scheme].mine,
    glass: css(glassAuthored[scheme].glass),
    glassBrd: css(glassAuthored[scheme].brd),
    glassFlat: css(glassAuthored[scheme].flat),
    tag: {
      moss: { ink: css(a.tagMossInk), bg: css(a.tagMossBg) },
      ochre: { ink: css(a.tagOchreInk), bg: css(a.tagOchreBg) },
      rosewood: { ink: css(a.tagRosewoodInk), bg: css(a.tagRosewoodBg) },
      ...Object.fromEntries(
        Object.entries(wheelAuthored[scheme]).map(([hue, w]) => [hue, { ink: css(w.ink), bg: css(w.bg) }]),
      ) as Record<keyof (typeof wheelAuthored)["light"], TagPalette>,
    },
  };
}

export const palettes: Record<SchemeName, Palette> = {
  light: build("light"),
  dark: build("dark"),
};

/**
 * The palette for one appearance — scheme × face.
 *
 * Paper's set is authored above (OKLCH, converted); mono's is generated from the same web
 * face (`./mono.ts`). Two palettes of ONE shape, chosen here, which is why no component
 * anywhere reads the face: it reads `theme.c`, as it always did.
 */
function monoPaletteSetOf(scheme: SchemeName, slug: string): Palette | null {
  const set = MONO_PALETTE_SETS[slug];
  if (!set) return null;
  const values = set[scheme];
  const fallback = monoPalettes[scheme];
  const value = (key: string, otherwise: string): string => values[key] ?? otherwise;
  const tag = (name: string, hue: TagHueName): TagPalette => ({
    ink: value(`--tg-${name}-ink`, fallback.tag[hue].ink),
    bg: value(`--tg-${name}-bg`, fallback.tag[hue].bg),
  });
  return {
    scheme,
    canvas: value("--canvas", fallback.canvas), panel: value("--panel", fallback.panel),
    float: value("--float", fallback.float), ink: value("--ink", fallback.ink),
    ink2: value("--ink2", fallback.ink2), ink3: value("--ink3", fallback.ink3),
    hair: value("--hair", fallback.hair), hairSoft: value("--hair-soft", fallback.hairSoft),
    tint: value("--tint", fallback.tint), tint2: value("--tint2", fallback.tint2),
    accent: value("--accent", fallback.accent), accentInk: value("--accent-ink", fallback.accentInk),
    accentSoft: value("--accent-soft", fallback.accentSoft), accentHair: value("--accent-hair", fallback.accentHair),
    onAccent: value("--on-accent", fallback.onAccent), scrim: value("--scrim", fallback.scrim),
    unreadWash: value("--unread-wash", fallback.unreadWash),
    markRead: Number(value("--mark-read", String(fallback.markRead))), markMine: Number(value("--mark-mine", String(fallback.markMine))),
    glass: fallback.glass, glassBrd: fallback.glassBrd, glassFlat: fallback.glassFlat,
    tag: {
      moss: tag("pottery", "moss"), ochre: tag("buch", "ochre"), rosewood: tag("privat", "rosewood"),
      olive: tag("olive", "olive"), verdigris: tag("verdigris", "verdigris"), denim: tag("denim", "denim"),
      indigo: tag("indigo", "indigo"), iris: tag("iris", "iris"), mulberry: tag("mulberry", "mulberry"),
      heather: tag("heather", "heather"),
    },
  };
}

export function paletteOf(scheme: SchemeName, face: FaceName = DEFAULT_FACE, slug: string | null = null): Palette {
  if (face !== "mono") return palettes[scheme];
  return (slug ? monoPaletteSetOf(scheme, slug) : null) ?? monoPalettes[scheme];
}

/**
 * A letter shown inverted in a dark reader — the web's pair (`message-body.css`, `.mb-sheet[data-dark]`):
 * the document's paper is `paper`, which the inversion turns into exactly `canvas`, the sheet behind it.
 */
export const letterInDark = { paper: "#e4e4e4", canvas: "#1b1b1b" } as const;
