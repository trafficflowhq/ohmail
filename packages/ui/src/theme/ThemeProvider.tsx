/**
 * Theme: an explicit preference is stamped as `data-theme` on <html>; "system" removes the
 * attribute so tokens.css's prefers-color-scheme fallback applies. The first client render
 * matches the server render (no storage or matchMedia reads during render); persisted state is
 * adopted post-mount, and `themeInitScript()` stamps it pre-paint. The face is a second
 * dimension: `data-face="mono"`, absent = paper, resolved device preference over synced
 * account face over Linux-only detection. "System" is whatever the host's optional
 * `systemScheme` source says, and `prefers-color-scheme` when it wired none — on Omarchy the
 * desktop theme's own mode, which the media query only learns through the GTK portal.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { armSchemeTransitions, withSchemeTransition } from "./scheme-transition.js";
import { monoPaletteOf } from "@ohmail/tokens/mono-palettes";
import { MONO_PALETTE_CSS_KEY, MONO_PALETTE_STYLE_ID, paintMonoPalette } from "./mono-palette.js";
export { setViewTransitions } from "./scheme-transition.js";

/** Did the value reach the jar — the answer `@ohmail/client-engine`'s door already returns. */
export type StorageVerdict = "stored" | "lost";

/**
 * The storage door is declared here and implemented by the host: writing
 * localStorage directly in a swallowed try made "your theme is remembered"
 * silently false in a private window, and this package may not import
 * `@ohmail/client-engine` (the dependency graph points upward). The host
 * hands the door in. There is no `null` door — absence is the only way to
 * say "this host wired none" — see {@link ThemePersistence}.
 */
export interface StorageDoor {
  get(key: string): string | null;
  set(key: string, value: string): StorageVerdict;
  remove(key: string): StorageVerdict;
}

/**
 * WHERE THIS PROVIDER IS KEEPING THE APPEARANCE, as a state a host and a test can READ.
 *
 * `unpersisted` is a first-class answer, not a fallback: with no door (or with `storageKey`
 * null, the explicit opt-out the showcases use) the choice holds for the session and NOTHING is
 * written — never a silent direct write behind the door's back. Two causes reach one state
 * because nothing downstream cares which: either way a reload starts from the default.
 */
export type ThemePersistence = "door" | "unpersisted";

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

/**
 * WHAT "THE SYSTEM" IS, when the host knows better than `prefers-color-scheme`.
 *
 * Declared here and implemented by the host, the {@link StorageDoor} idiom. On Omarchy with
 * the theme feed live, the system's scheme is the ACTIVE DESKTOP THEME's mode, which
 * `prefers-color-scheme` only learns through the GTK portal and may not learn at all. The
 * PAINT never needs this — under `system` the face's no-explicit-theme rule already carries
 * the live theme's own set — but the label has to be true and the cycle has to know what a
 * press would change. `null` means "this source cannot say", and matchMedia answers instead.
 */
export interface SystemSchemeSource {
  get(): ResolvedTheme | null;
  subscribe(onChange: () => void): () => void;
}

/**
 * THE CYCLE, as one pure rule both the press and the label read.
 *
 *  · from auto → the explicit OPPOSITE of what is rendered, so the first press always shows;
 *  · from an explicit scheme the system does not share → the other explicit scheme;
 *  · from an explicit scheme the system DOES share → auto, the hand-back, which leaves the
 *    canvas alone by construction.
 * Three presses return home; a fixed ring light → dark → auto was rejected because on a light
 * system the first press out of auto changes nothing.
 */
export function nextSchemePreference(
  preference: ThemePreference,
  systemScheme: ResolvedTheme,
): ThemePreference {
  if (preference === "system") return systemScheme === "dark" ? "light" : "dark";
  if (preference === systemScheme) return "system";
  return preference === "dark" ? "light" : "dark";
}
/** The appearance face — `paper` is today's look, `mono` the tiling one. */
export type FaceName = "paper" | "mono";
export const FACE_SCOPE_KEY = "ohmail.face.scope";

/**
 * WHETHER MONO FOLLOWS THE DESKTOP'S OWN THEME — declared here, implemented by the host (the
 * {@link SystemSchemeSource} idiom). True only where the desktop app runs on an Omarchy system
 * and its theme feed is live; every other host omits it, and Mono wears the chosen palette.
 */
export interface MonoFollowSource {
  get(): boolean;
  subscribe(onChange: () => void): () => void;
}
/** The layout arrangement — `classic` is today's, `zero` the tiling one (3b builds it). */
export type LayoutName = "classic" | "zero";

export interface ThemeContextValue {
  /** The stored preference (may be "system"). */
  preference: ThemePreference;
  /** What is actually rendered right now. */
  resolved: ResolvedTheme;
  setTheme: (preference: ThemePreference) => void;
  /**
   * One press of the rail's scheme control — {@link nextSchemePreference}, read at PRESS time
   * so a desktop theme that changed between two presses is obeyed rather than remembered.
   */
  cycle: () => void;
  /** What a press would select, for a control that states its own next step. */
  next: ThemePreference;
  /** What that next state would RENDER, so the label can say "Auto (dark)" truthfully. */
  nextResolved: ResolvedTheme;
  /** The face actually rendered right now (preference ?? account ?? detection). */
  face: FaceName;
  /** This device's explicit face choice, or null when it never made one. */
  facePreference: FaceName | null;
  /** An explicit This device choice takes precedence over the saved account look. */
  deviceFaceExplicit: boolean;
  /** The account-level synced face as last adopted, or null for "no account choice". */
  accountFace: FaceName | null;
  /**
   * Post-mount Linux-desktop detection (false during SSR and the first client render).
   * Exposed so a host can decide whether the Option B offer is owed.
   */
  linuxDevice: boolean;
  /** "Only this device": set (or clear, with null) this device's explicit face. */
  setFace: (face: FaceName | null, explicit?: boolean) => void;
  /**
   * The layout arrangement (MONO-CONTRACT.md). Always concrete; absent attribute reads
   * as "classic". The zero layout itself is 3b's work — the machinery exists first so no
   * second provider ever needs to race the attribute.
   */
  layout: LayoutName;
  /** The host opted into the face and layout controls. */
  layoutEnabled: boolean;
  setLayout: (layout: LayoutName | null) => void;
  /**
   * Teaching intensity, the contract's one JS-visible switch: 0 (paper, calm) / 1 (mono,
   * loud). Derived from the face — CSS reads the same fact as `--teach`.
   */
  teach: 0 | 1;
  /**
   * Adopt what the account said (from the host's `GET /consent` read or a settings write's
   * echo) — NEVER a write to the account. Mirrors to storage for the next boot's pre-paint
   * stamp. Null means "the account has no preference" and clears the mirror.
   */
  adoptAccountFace: (face: FaceName | null) => void;
  /** Mono's chosen palette, by slug; null is Standard, Mono's own pair. */
  palette: string | null;
  /** Choose a palette on this device (null for Standard). Painted at once while Mono is worn. */
  setPalette: (palette: string | null) => void;
  /** Adopt the account's palette (a read or a write's echo) — never a write to the account. */
  adoptAccountPalette: (palette: string | null) => void;
  /** Mono follows the desktop theme here, so no palette is worn and none is offered. */
  monoFollows: boolean;
  /**
   * Where this provider is keeping the appearance — `unpersisted` when the host wired no
   * {@link StorageDoor} (or turned `storageKey` off), and then nothing is written at all. A state
   * a host can render and a test can read, rather than a silence to be inferred.
   */
  persistence: ThemePersistence;
}

const useFaceStamp = typeof window === "undefined" ? useEffect : useLayoutEffect;

const ThemeContext = createContext<ThemeContextValue | null>(null);

function isPreference(v: unknown): v is ThemePreference {
  return v === "light" || v === "dark" || v === "system";
}

/**
 * The look's former stored value. Older builds wrote it to the device pin and the account
 * mirror; it is read as Mono and never written again.
 */
export const LEGACY_MONO_FACE = "ohmarchy";

/** A stored or wired face, the former name read as Mono; null for anything else. */
export function faceOf(v: unknown): FaceName | null {
  if (v === LEGACY_MONO_FACE) return "mono";
  return v === "paper" || v === "mono" ? v : null;
}

function isLayout(v: unknown): v is LayoutName {
  return v === "classic" || v === "zero";
}

/**
 * "A Linux desktop, as far as a browser can tell" — the Option B detection, shared by the
 * provider and (re-encoded, kept in sync by ui's own face test) the init script.
 *
 * `navigator.platform` still carries "Linux x86_64" on every Linux desktop browser and is
 * the narrowest signal available; Android and ChromeOS both ALSO report Linux platforms, so
 * their UA markers subtract. This cannot see Omarchy, only Linux — MONO-PLAN.md §5
 * names that limit and takes the bet; the guardrails are that the default is device-only,
 * one tap flips it back, and an explicit choice always outranks it.
 */
export function linuxDesktopDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform = navigator.platform ?? "";
  const ua = navigator.userAgent ?? "";
  return /Linux/.test(platform) && !/Android|CrOS/.test(ua);
}

function systemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || !window.matchMedia) return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function readStored(door: StorageDoor, storageKey: string): ThemePreference | null {
  const stored = door.get(storageKey);
  return isPreference(stored) ? stored : null;
}

/**
 * A tiny inline script that stamps the persisted theme on <html> before
 * first paint (same contract as the provider: absent attribute = follow
 * the system, which tokens.css resolves via prefers-color-scheme).
 * Render it as the first child of <body> (or in <head>):
 *
 *   <script dangerouslySetInnerHTML={{ __html: themeInitScript() }} />
 */
export function themeInitScript(
  storageKey = "ohmail.theme",
  opts: {
    /**
     * Stamp the FACE and LAYOUT axes too. OPT-IN, and false is the safe default on purpose
     * (review-caught): every host mounts this provider — the landing, the admin console —
     * but only hosts that wired the face CONTROLS may activate the face, or a Linux visitor
     * gets a mono landing with no way back. The product door passes true.
     */
    faces?: boolean;
    /** Use paper while a signed-in host awaits an account look and has no saved face. */
    deferLinuxFace?: boolean;
    faceStorageKey?: string;
    accountFaceStorageKey?: string;
    /** The host's owner expression, or null when this document cannot use the account mirror. */
    accountFaceOwner?: { storageKey: string; read: string | null };
    layoutStorageKey?: string;
  } = {},
): string {
  const key = JSON.stringify(storageKey);
  const themeHalf =
    `(function(){try{var t=localStorage.getItem(${key});if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;
  if (!opts.faces) return themeHalf + `})()`;
  const faceKey = JSON.stringify(opts.faceStorageKey ?? "ohmail.face");
  const accountKey = JSON.stringify(opts.accountFaceStorageKey ?? "ohmail.face.account");
  const layoutKey = JSON.stringify(opts.layoutStorageKey ?? "ohmail.layout");
  const owner = opts.accountFaceOwner;
  const ownFace = owner?.read
    ? `try{var o=${owner.read};if(o!==null&&localStorage.getItem(${JSON.stringify(owner.storageKey)})===o)f=localStorage.getItem(${accountKey})}catch(e){}if(f===${JSON.stringify(LEGACY_MONO_FACE)})f="mono";`
    : "";
  const deviceFace = `try{f=localStorage.getItem(${faceKey})}catch(e){}if(f===${JSON.stringify(LEGACY_MONO_FACE)})f="mono";`;
  const faceHalf = "var f=null;" + (owner
    ? `try{if(localStorage.getItem(${JSON.stringify(FACE_SCOPE_KEY)})==="device"){${deviceFace}}}catch(e){}` +
      `if(f!=="paper"&&f!=="mono"){${ownFace}}if(f!=="paper"&&f!=="mono"){${deviceFace}}`
    : deviceFace + `if(f!=="paper"&&f!=="mono"){try{f=localStorage.getItem(${accountKey})}catch(e){}if(f===${JSON.stringify(LEGACY_MONO_FACE)})f="mono"}`);
  return (
    themeHalf +
    faceHalf +
    (opts.deferLinuxFace
      ? ""
      : `if(f!=="paper"&&f!=="mono")f=(/Linux/.test(navigator.platform||"")&&!/Android|CrOS/.test(navigator.userAgent||""))?"mono":"paper";`) +
    `if(f==="mono")try{document.documentElement.dataset.face="mono"}catch(e){}` +
    // The chosen Mono palette, as last painted: its rule text, so the first frame wears it.
    `if(f==="mono")try{var pc=localStorage.getItem(${JSON.stringify(MONO_PALETTE_CSS_KEY)});` +
    `if(pc&&!document.getElementById(${JSON.stringify(MONO_PALETTE_STYLE_ID)})){var ps=document.createElement("style");` +
    `ps.id=${JSON.stringify(MONO_PALETTE_STYLE_ID)};ps.textContent=pc;document.head.appendChild(ps)}}catch(e){}` +
    `var l=null;try{l=localStorage.getItem(${layoutKey})}catch(e){}` +
    `if(l==="zero")try{document.documentElement.dataset.layout="zero"}catch(e){}})()`
  );
}

export interface ThemeProviderProps {
  children: ReactNode;
  /** Keep the paper attribute on hosts whose product accent uses it. */
  stampPaper?: boolean;
  /** Initial preference; defaults to following the system. */
  defaultPreference?: ThemePreference;
  /**
   * The key the preference is kept under, through {@link ThemeProviderProps.storage}. `null`
   * turns persistence off for ALL FOUR keys — the host's explicit opt-out, and the same named
   * state as passing no door ({@link ThemePersistence}).
   */
  storageKey?: string | null;
  /** Device-pin key for the face; `storageKey === null` turns it off with the rest. */
  faceStorageKey?: string;
  /** Account-mirror key for the face (what the init script reads on the next boot). */
  accountFaceStorageKey?: string;
  /** Device key for the layout; `storageKey === null` turns it off with the rest. */
  layoutStorageKey?: string;
  /** Device key for Mono's palette (the painted rule is kept beside it under `ohmail.palette.css`). */
  paletteStorageKey?: string;
  /** Whether Mono follows the desktop theme on this host — see {@link MonoFollowSource}. */
  monoFollows?: MonoFollowSource;
  /**
   * What the SYSTEM's scheme is on this host, when the host knows better than the media query
   * — see {@link SystemSchemeSource}. Omitted (the webapp, the served host client) ⇒
   * `prefers-color-scheme`, exactly as before.
   */
  systemScheme?: SystemSchemeSource;
  /**
   * Activate the FACE and LAYOUT axes on this host. OPT-IN, default false (review-caught):
   * the provider is mounted by every surface — landing, admin — but only a host whose UI
   * wired the face controls may detect/stamp it, or a Linux visitor's landing flips to a
   * half-skinned mono with no control anywhere to flip back. With false the provider is
   * exactly the pre-face provider: face reads "paper", teach 0, nothing stamped, storage
   * untouched.
   */
  faces?: boolean;
  /** Defer automatic Linux styling until the host supplies the account's face or confirms there is none. */
  deferLinuxFace?: boolean;
  /** Let the account face supersede a stored device pin until a new device choice is made. */
  preferAccountFace?: boolean;
  /** A host may fence adopted account appearance to its current browser owner. */
  accountFaceScope?: string | null;
  /** A host can read a remembered face while waiting to confirm its account. */
  accountFaceReadScope?: string | null;
  /**
   * THE DOOR EVERY WRITE GOES THROUGH, handed in by the host — see {@link StorageDoor}. Omit it and this provider
   * persists nothing ({@link ThemePersistence} `unpersisted`): the choice holds for the session, no jar is touched,
   * and the host has not accidentally promised a memory. There is no `null` door, so "no host wired one" cannot be
   * confused with "one was supplied and is empty". Hoist it out of the render — `const DOOR =
   * localStorageDoor("theme")` at module scope. A door built inline is a new object every render; the provider reads
   * it through a ref so that costs nothing, but the intent is one door per host, not one per frame.
   */
  storage?: StorageDoor;
}

/** The door that writes nothing, for a host that wired none. Reads answer "no stored value". */
const NO_DOOR: StorageDoor = {
  get: () => null,
  set: () => "lost",
  remove: () => "lost",
};

export function ThemeProvider({
  children,
  defaultPreference = "system",
  storageKey = "ohmail.theme",
  faceStorageKey = "ohmail.face",
  accountFaceStorageKey = "ohmail.face.account",
  layoutStorageKey = "ohmail.layout",
  paletteStorageKey = "ohmail.palette",
  monoFollows,
  faces = false,
  stampPaper = false,
  deferLinuxFace = false,
  preferAccountFace = false,
  accountFaceScope,
  accountFaceReadScope = accountFaceScope,
  storage,
  systemScheme,
}: ThemeProviderProps) {
  /**
   * PERSISTENCE IS DECIDED ONCE, HERE. `storage` absent = the host wired no door;
   * `storageKey === null` = the host turned persistence off (showcases, tests). Two causes, one
   * state, because nothing below cares which: either way no jar is touched and a reload starts
   * from the default.
   */
  const persistence: ThemePersistence =
    storage !== undefined && storageKey !== null ? "door" : "unpersisted";
  /**
   * THE ONE GATE. Every read and every write below goes through this ref and nothing else checks
   * `storageKey === null` again — six such checks stood beside it, and a second mechanism covering
   * the first is a pair of guards neither of which can be watched fail (measured: mutating this
   * line left every case green).
   *
   * A ref rather than a dependency because a door is a CAPABILITY, not data: which door a mounted
   * provider uses cannot change under it, and this keeps every effect's dependency list exactly
   * what it was before the door existed.
   */
  const doorRef = useRef<StorageDoor>(NO_DOOR);
  doorRef.current = persistence === "door" && storage ? storage : NO_DOOR;
  // null = not yet hydrated: render with the deterministic default and do
  // NOT touch <html> — the themeInitScript stamp stays in charge until the
  // stored preference has been adopted post-mount.
  const [stored, setStored] = useState<ThemePreference | null>(null);
  const [system, setSystem] = useState<ResolvedTheme>("light");
  /* What the host's source says, or null for "it cannot say" — which is also the pre-adoption
     state, so the first client render still matches the server's. A ref beside the state
     because `cycle` reads the source at PRESS time, not at the render that wired the handler. */
  const [sourceScheme, setSourceScheme] = useState<ResolvedTheme | null>(null);
  const sourceRef = useRef<SystemSchemeSource | undefined>(undefined);
  sourceRef.current = systemScheme;
  // undefined = not yet hydrated (the same contract as `stored === null` above; the face
  // needs a third state because null is meaningful — "adopted, and no pin exists").
  const [devicePin, setDevicePin] = useState<FaceName | null | undefined>(undefined);
  const [deviceFaceChanged, setDeviceFaceChanged] = useState(false);
  const [deviceFaceExplicit, setDeviceFaceExplicit] = useState(false);
  // Undefined means the account look is still unknown; null is a confirmed absence.
  const [accountFace, setAccountFaceState] = useState<FaceName | null>();
  const activeFaceScope = useRef(accountFaceScope);
  useFaceStamp(() => { activeFaceScope.current = accountFaceScope; }, [accountFaceScope]);
  const [faceScope, setFaceScope] = useState(accountFaceReadScope);
  if (faceScope !== accountFaceReadScope) {
    setFaceScope(accountFaceReadScope);
    setAccountFaceState(undefined);
  }
  const [linux, setLinux] = useState(false);
  // undefined = not yet hydrated, devicePin's contract; null = adopted, no stored layout.
  const [layoutPin, setLayoutPin] = useState<LayoutName | null | undefined>(undefined);
  // undefined = not yet hydrated; null = Standard.
  const [palette, setPaletteState] = useState<string | null | undefined>(undefined);
  const [follows, setFollows] = useState(false);

  const preference: ThemePreference = stored ?? defaultPreference;

  // Post-mount adoption: persisted preference + the real OS theme.
  // Declared first so the stamp effect below runs with the adopted value.
  useEffect(() => {
    setStored((current) => {
      if (current !== null) return current; // a click beat us to it — user wins
      return (storageKey ? readStored(doorRef.current, storageKey) : null) ?? defaultPreference;
    });
    setSystem(systemTheme());
  }, [storageKey, defaultPreference]);

  // Before the next paint, adopt the device pin and the account mirror (the previous session's
  // adopted answer — the live one arrives via adoptAccountFace when the host's consent
  // read lands), and the Linux detection. SSR and the first client render stay "paper".
  useFaceStamp(() => {
    if (!faces) return; // the axis is not active on this host — leave storage and state alone
    setDevicePin((current) => {
      if (current !== undefined) return current; // a click beat us to it — user wins
      const raw = doorRef.current.get(faceStorageKey);
      const pin = faceOf(raw);
      // The former name is read as Mono and the new value written from then on.
      if (pin !== null && raw !== pin) doorRef.current.set(faceStorageKey, pin);
      return pin;
    });
    setDeviceFaceExplicit(doorRef.current.get(FACE_SCOPE_KEY) === "device");
    setAccountFaceState((current) => {
      if (current !== undefined) return current; // a live adoption beat the mirror — it wins
      const raw = doorRef.current.get(accountFaceStorageKey);
      const mirrored = faceOf(raw);
      if (mirrored !== null && raw !== mirrored) doorRef.current.set(accountFaceStorageKey, mirrored);
      return mirrored ?? undefined;
    });
    setLayoutPin((current) => {
      if (current !== undefined) return current; // a click beat us to it — user wins
      const raw = doorRef.current.get(layoutStorageKey);
      return isLayout(raw) ? raw : null;
    });
    setPaletteState((current) => (current !== undefined ? current : monoPaletteOf(doorRef.current.get(paletteStorageKey))));
    setLinux(linuxDesktopDevice());
  }, [faces, storageKey, faceStorageKey, accountFaceStorageKey, layoutStorageKey, paletteStorageKey, accountFaceReadScope]);

  // Whether Mono follows the desktop theme: the host's answer, post-mount like every adoption.
  useEffect(() => {
    if (!monoFollows) {
      setFollows(false);
      return;
    }
    const read = () => setFollows(monoFollows.get());
    read();
    return monoFollows.subscribe(read);
  }, [monoFollows]);

  // Stamp <html data-theme> exactly like the prototype: absent = system.
  // Skipped until adoption so hydration never clobbers the pre-paint stamp.
  useEffect(() => {
    if (stored === null) return;
    const root = document.documentElement;
    /* The STAMP goes inside the crossfade and the storage write stays outside it: the helper's
       callback is what the document is snapshotted around, and a jar write is not a paint. The
       adoption stamp below runs before the arming effect's frame, so it is instant — the window
       does not fade into existence. */
    withSchemeTransition(() => {
      if (stored === "system") delete root.dataset.theme;
      else root.dataset.theme = stored;
    });
    // The door answers "lost" for a blocked jar and raises the host's own notice; the in-memory
    // preference still applies, which is what makes the degradation honest rather than silent.
    if (storageKey) doorRef.current.set(storageKey, stored);
  }, [stored, storageKey]);

  /* ARM THE CROSSFADE ONE FRAME AFTER MOUNT — declared AFTER the stamp effect and deferred to
     the next frame, so both boot stamps (the pre-paint init script and the adoption above) have
     already landed instantly. `requestAnimationFrame` is the definition of "after first paint";
     a timeout is the fallback for a runtime without one. */
  useEffect(() => {
    if (typeof requestAnimationFrame === "function") {
      const id = requestAnimationFrame(() => armSchemeTransitions());
      return () => cancelAnimationFrame(id);
    }
    const id = setTimeout(() => armSchemeTransitions(), 0);
    return () => clearTimeout(id);
  }, []);

  // Track the OS preference while in system mode.
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setSystem(mq.matches ? "dark" : "light");
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  // …and the host's own answer, when it wired one. Post-mount like every other adoption.
  useEffect(() => {
    if (!systemScheme) {
      setSourceScheme(null);
      return;
    }
    const read = () => setSourceScheme(systemScheme.get());
    read();
    return systemScheme.subscribe(read);
  }, [systemScheme]);

  const systemNow: ResolvedTheme = sourceScheme ?? system;
  const resolved: ResolvedTheme = preference === "system" ? systemNow : preference;
  const next = nextSchemePreference(preference, systemNow);
  const nextResolved: ResolvedTheme = next === "system" ? systemNow : next;
  const useLinuxDefault = linux && (!deferLinuxFace || accountFace !== undefined);
  const savedAccountFace = preferAccountFace && !deviceFaceChanged && !deviceFaceExplicit ? accountFace : null;
  const face: FaceName =
    savedAccountFace ?? devicePin ?? accountFace ?? (useLinuxDefault ? "mono" : "paper");
  const layout: LayoutName = layoutPin ?? "classic";
  const teach: 0 | 1 = face === "mono" ? 1 : 0;

  // Stamp <html data-face> — absent = paper. Skipped until adoption, so the init script's
  // pre-paint stamp is never clobbered by a hydrating render that has not read storage yet.
  useFaceStamp(() => {
    if (!faces || devicePin === undefined) return;
    const root = document.documentElement;
    if (face === "mono" || stampPaper) root.dataset.face = face;
    else delete root.dataset.face;
  }, [faces, devicePin, face, stampPaper]);

  /* Paint Mono's palette while Mono is worn and does not follow the desktop: the palette's rule,
     kept beside the choice for the next boot's pre-paint stamp. Standard, paper and a followed
     desktop theme remove it; the static face block (or the live feed's rule) then stands. */
  const paintedPalette = faces && palette !== undefined && face === "mono" && !follows ? palette : null;
  useEffect(() => {
    if (!faces || palette === undefined) return;
    let current = true;
    void paintMonoPalette(paintedPalette, () => current).then((css) => {
      if (!current || follows) return;
      // Only a worn palette or a Standard choice changes the cache: paper keeps it for Mono's return.
      if (css !== null) doorRef.current.set(MONO_PALETTE_CSS_KEY, css);
      else if (palette === null) doorRef.current.remove(MONO_PALETTE_CSS_KEY);
    });
    return () => {
      current = false;
    };
  }, [faces, palette, paintedPalette, follows, paletteStorageKey]);

  // Stamp <html data-layout> — absent = classic, the same skip-until-adoption contract.
  useEffect(() => {
    if (!faces || layoutPin === undefined) return;
    const root = document.documentElement;
    if (layout === "zero") root.dataset.layout = "zero";
    else delete root.dataset.layout;
  }, [faces, layoutPin, layout]);

  const setTheme = useCallback((p: ThemePreference) => setStored(p), []);
  const cycle = useCallback(() => {
    setStored((prev) =>
      nextSchemePreference(prev ?? defaultPreference, sourceRef.current?.get() ?? systemTheme()),
    );
  }, [defaultPreference]);

  const setFace = useCallback(
    (next: FaceName | null, explicit = false) => {
      setDeviceFaceChanged(true);
      setDevicePin(next);
      setDeviceFaceExplicit(next !== null && explicit);
      // The in-memory choice applies either way; "lost" is what the host's notice is for.
      if (next === null) doorRef.current.remove(faceStorageKey);
      else doorRef.current.set(faceStorageKey, next);
      if (next !== null && explicit) doorRef.current.set(FACE_SCOPE_KEY, "device");
      else doorRef.current.remove(FACE_SCOPE_KEY);
    },
    [storageKey, faceStorageKey],
  );

  const setLayout = useCallback(
    (next: LayoutName | null) => {
      setLayoutPin(next);
      if (next === null) doorRef.current.remove(layoutStorageKey);
      else doorRef.current.set(layoutStorageKey, next);
    },
    [storageKey, layoutStorageKey],
  );

  const setPalette = useCallback(
    (chosen: string | null) => {
      const next = monoPaletteOf(chosen);
      setPaletteState(next);
      if (next === null) doorRef.current.remove(paletteStorageKey);
      else doorRef.current.set(paletteStorageKey, next);
    },
    [paletteStorageKey],
  );

  const adoptAccountPalette = useCallback(
    (next: string | null) => {
      if (accountFaceScope === null || activeFaceScope.current !== accountFaceScope) return;
      setPalette(next);
    },
    [setPalette, accountFaceScope],
  );

  const adoptAccountFace = useCallback(
    (next: FaceName | null) => {
      if (accountFaceScope === null || activeFaceScope.current !== accountFaceScope) return;
      setAccountFaceState(next);
      // A lost mirror write means the NEXT boot's init script cannot stamp the account's face
      // pre-paint; the account answer itself lives on the server and is re-adopted then.
      if (next === null) doorRef.current.remove(accountFaceStorageKey);
      else doorRef.current.set(accountFaceStorageKey, next);
    },
    [storageKey, accountFaceStorageKey, accountFaceScope],
  );

  const value = useMemo(
    () => ({
      preference,
      resolved,
      setTheme,
      cycle,
      next,
      nextResolved,
      face,
      facePreference: devicePin ?? null,
      deviceFaceExplicit,
      accountFace: accountFace ?? null,
      linuxDevice: linux,
      setFace,
      layout,
      layoutEnabled: faces,
      setLayout,
      teach,
      adoptAccountFace,
      palette: palette ?? null,
      setPalette,
      adoptAccountPalette,
      monoFollows: follows,
      persistence,
    }),
    [preference, resolved, setTheme, cycle, next, nextResolved, face, devicePin, deviceFaceExplicit, accountFace, linux, setFace, layout, faces, setLayout, teach, adoptAccountFace, palette, setPalette, adoptAccountPalette, follows, persistence],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>");
  return ctx;
}

/**
 * The theme, or `null` when there is no provider — for a component that renders BOTH inside
 * the app shell and outside it.
 *
 * `useTheme` throws off-provider, and that is correct for the app's own chrome, which always
 * has one. `MessageBody` does not: it is mounted bare in the desktop shell and in unit tests
 * that render it directly (`message-body.test.ts`), and a message must still render there.
 * So it reads the theme through this and treats `null` as light — the same default the
 * provider itself starts from before it has adopted a preference.
 */
export function useOptionalTheme(): ThemeContextValue | null {
  return useContext(ThemeContext);
}
