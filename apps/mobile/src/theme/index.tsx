/**
 * Theme resolution: preference + system appearance + face → one `Theme` in context. `useTheme()` is the only way a
 * screen gets a colour, a shadow or a type preset; no component holds a literal colour (`test/theme.test.ts` greps
 * for stray `#rrggbb`/`rgba(`/`oklch(`). The face is a second appearance dimension, orthogonal to light/dark: the
 * scheme picks a palette, the face picks which SET of palettes, radii, lifts and easings the theme is assembled from
 * — both sets have one shape and the swap happens here, so every component keeps reading `t.c`, `t.radius` and
 * `t.lift()` unchanged (the one-UI law expressed structurally, MONO-CONTRACT.md). The face arrives as a prop,
 * resolved above this provider (`./face.ts`) from the device pin and the account's synced answer — the account half
 * is a `GET /consent` field, and this module has no wire.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { AccessibilityInfo, Text, useColorScheme, type LayoutChangeEvent, type ViewStyle } from "react-native";
import { DEFAULT_FACE, teachOf, type FaceName } from "./face";
import { lift, liftIsRing, liftUp, type LiftLevel } from "./lift";
import { monoEasing, monoRadius } from "./mono";
import { paletteOf, type Palette, type SchemeName } from "./palette";
import { type as typePresets } from "./type";
import { HIT, layout, motion, radius, space, zLayer } from "./tokens";
import { FIRST_READING, readProbe, textCapOf, textKeyOf } from "./text-scale";
import { useTextEpoch } from "./text-epoch";
import { MailThemeContext } from "./mail-context";
import type { MonoPaletteSlug } from "../state/appearance-store";

export * from "./face";
export * from "./oklch";
export * from "./mono";
export * from "./palette";
export * from "./lift";
export * from "./type";
export * from "./tokens";
export * from "./text-scale";

export type ThemePref = "system" | "light" | "dark";

/**
 * The radius ladder as the THEME exposes it — the same keys, widened from paper's literal
 * numbers, because a face supplies its own values for them (`monoRadius`). The paper ladder
 * itself keeps its literal types in `./tokens`, where the fidelity test reads them.
 */
export type ThemeRadius = Readonly<Record<keyof typeof radius, number>>;

/**
 * `motion` as the theme exposes it: the easing pair widened for the same reason as the radii (a
 * face moves the curves), the DURATIONS not widened at all — a face changes how a transition
 * eases, never how long the product makes somebody wait.
 */
export interface ThemeMotion {
  readonly easing: {
    readonly spring: readonly [number, number, number, number];
    readonly swift: readonly [number, number, number, number];
  };
  readonly duration: typeof motion.duration;
}

export interface Theme {
  scheme: SchemeName;
  /** The mail routes opt into the Paper design tokens. */
  mail?: true;
  /** The face actually rendered right now. Always concrete — `paper` is the resting value. */
  face: FaceName;
  /**
   * Teaching intensity, the contract's ONE JS-visible switch: 0 (paper, calm) / 1 (mono,
   * loud). Derived from the face, so the two can never disagree.
   */
  teach: 0 | 1;
  c: Palette;
  type: typeof typePresets;
  radius: ThemeRadius;
  space: typeof space;
  layout: typeof layout;
  motion: ThemeMotion;
  zLayer: typeof zLayer;
  hit: number;
  /** Shadow ladder, pre-bound to the active scheme. */
  lift: (level: LiftLevel) => ViewStyle;
  /** The same ladder, falling upward — the bottom decision bar's occlusion. */
  liftUp: (level: LiftLevel) => ViewStyle;
  /** The face lifts by flat rings (its `l1` is a ring): a control lifted by it draws no ring of its own. */
  ringed: boolean;
  /**
   * True when the OS asks for reduced motion. Blanc's policy is verbatim from
   * the prototype: transitions collapse to *instant*, never merely slower.
   */
  reduceMotion: boolean;
  /** ms, already zeroed when `reduceMotion` is on — the one place that decides. */
  ms: (d: keyof typeof motion.duration) => number;
  /**
   * The `maxFontSizeMultiplier` EVERY `Text` and `TextInput` carries. It never caps anything; its
   * value moves when the system text size does, which is what makes each node re-measure
   * (`./text-scale.ts`).
   */
  textCap: number;
  /**
   * The `minimumFontScale` every `Text` carries beside the cap: the part of the measurement cache's key
   * that moves with it, so a moved cap is measured again rather than read back (`./text-scale.ts`).
   */
  textKey: number;
}

const ThemeContext = createContext<Theme | null>(null);

export function useTheme(): Theme {
  const root = useContext(ThemeContext);
  const t = useContext(MailThemeContext) ?? root;
  if (!t) throw new Error("useTheme() outside <ThemeProvider>");
  return t;
}

/**
 * The face's non-colour half, assembled once per face.
 *
 * Radius comes from the generated ladder; easing is the two curves mono really moves, spread
 * over paper's `motion` so the DURATIONS (and `reduceMotion`'s zeroing of them) stay one table —
 * a face changes how a transition eases, never how long the product waits.
 */
function faceTokens(face: FaceName): { radius: ThemeRadius; motion: ThemeMotion } {
  if (face !== "mono") return { radius, motion };
  return {
    radius: monoRadius,
    motion: { ...motion, easing: { spring: monoEasing.spring, swift: monoEasing.swift } },
  };
}

export function ThemeProvider({
  pref,
  face = DEFAULT_FACE,
  palette = null,
  children,
}: {
  pref: ThemePref;
  /** The resolved appearance face — see `./face.ts`. Absent = paper, the resting value. */
  face?: FaceName;
  palette?: MonoPaletteSlug | null;
  children: ReactNode;
}) {
  const system = useColorScheme();
  const reduceMotion = useReduceMotion();
  const scheme: SchemeName = pref === "system" ? (system === "dark" ? "dark" : "light") : pref;
  const [scale, setScale] = useState(FIRST_READING);
  const onProbe = useCallback(
    (e: LayoutChangeEvent) => {
      const height = e.nativeEvent.layout.height;
      setScale((prev) => readProbe(prev, height));
    },
    [],
  );
  const textGeneration = scale.generation + useTextEpoch();
  const textCap = textCapOf(textGeneration);
  const textKey = textKeyOf(textGeneration);

  const value = useMemo<Theme>(() => {
    const faced = faceTokens(face);
    return {
      scheme,
      face,
      teach: teachOf(face),
      c: paletteOf(scheme, face, palette),
      type: typePresets,
      radius: faced.radius,
      space,
      layout,
      motion: faced.motion,
      zLayer,
      hit: HIT,
      lift: (level: LiftLevel) => lift(scheme, level, face),
      liftUp: (level: LiftLevel) => liftUp(scheme, level, face),
      ringed: liftIsRing(scheme, "l1", face),
      reduceMotion,
      // The face's easing, paper's durations — `motion.duration` is deliberately not faced.
      ms: (d) => (reduceMotion ? 0 : motion.duration[d]),
      textCap,
      textKey,
    };
  }, [scheme, face, palette, reduceMotion, textCap, textKey]);

  return (
    <ThemeContext.Provider value={value}>
      {children}
      {/* The text-size probe: one invisible line whose height is the live system scale. */}
      <Text
        onLayout={onProbe}
        maxFontSizeMultiplier={textCap} minimumFontScale={textKey}
        numberOfLines={1}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[typePresets.h1, { position: "absolute", top: 0, left: 0, opacity: 0 }]}
      >
        Ag
      </Text>
    </ThemeContext.Provider>
  );
}

/** Live `prefers-reduced-motion` equivalent. */
export function useReduceMotion(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled().then((v) => {
      if (alive) setOn(v);
    });
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setOn);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return on;
}
