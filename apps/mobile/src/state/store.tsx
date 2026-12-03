/**
 * App-local preferences — the one piece of client state that is not the mirror: the light/dark
 * preference and the face pin (paper / mono, "only this device"). Both are DEVICE-LOCAL and
 * both survive relaunch, in one record, because persisting one while the other reset is an
 * incoherence. The scheme stays device-only for the reason the face does not: a face is a taste
 * that follows the person, a scheme belongs to the machine in front of you.
 *
 * The ordering and the keystore live in `appearance-store.ts`; this component is the wiring.
 * With no `kv` nothing is persisted and the choice holds for the session.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { FaceName } from "../theme/face";
import type { MonoPaletteSlug } from "./appearance-store";
import type { ThemePref } from "./model";
import type { SecureKV } from "./servers";
import { appearanceStore, DEFAULT_APPEARANCE, type StoredAppearance } from "./appearance-store";
import { DEFAULT_IMAGE_QUALITY_LEVEL, type ImageQualityLevel } from "../compose/attach";
import { pictureQualityStore } from "./picture-quality-store";
import { faceMirrorStore, type FaceMirror } from "./face-scope";
import { impersonationSeenStore } from "./impersonation-seen-store";

export interface Prefs {
  themePref: ThemePref;
  setTheme: (pref: ThemePref) => void;
  /**
   * THIS DEVICE's explicit face choice, or `null` when it has made none. Outranks the account's
   * synced face on this device, because that is what the "only this device" scope promised when
   * it was chosen — `resolveFace` in `src/theme/face.ts` is the whole of the order.
   */
  facePin: FaceName | null;
  /** Pin this device's face, or pass `null` to hand it back to the account. Instant, local. */
  setFacePin: (face: FaceName | null) => void;
  palette: MonoPaletteSlug | null;
  setPalette: (palette: MonoPaletteSlug | null) => void;
  faceOnlyHere?: true;
  pinLook: (face: FaceName) => void;
  /** The account's look as last adopted here, kept across launches (`face-scope.ts`). */
  faceMirror: FaceMirror | null;
  setFaceMirror: (mirror: FaceMirror | null) => void;
  /** How much a picked picture is shrunk before it is attached — the web's dial, kept here. */
  pictureQuality: ImageQualityLevel;
  setPictureQuality: (level: ImageQualityLevel) => void;
  /** The newest impersonation filing this phone acknowledged in the Screener, ISO; `""` for none. */
  impersonationSeen: string;
  setImpersonationSeen: (iso: string) => void;
}

const PrefsContext = createContext<Prefs | null>(null);

export function usePrefs(): Prefs {
  const prefs = useContext(PrefsContext);
  if (!prefs) throw new Error("usePrefs() outside <PrefsProvider>");
  return prefs;
}

export function PrefsProvider({ kv, children }: { kv?: SecureKV; children: ReactNode }) {
  const [state, setState] = useState<StoredAppearance>(DEFAULT_APPEARANCE);
  /* Built once per mount, like the locale provider's sequencer, so a caller passing a fresh
     keystore binding each render does not rebuild it. */
  const store = useMemo(() => appearanceStore(kv, setState), []);
  const [pictureQuality, setPictureQualityState] = useState<ImageQualityLevel>(DEFAULT_IMAGE_QUALITY_LEVEL);
  const pictures = useMemo(() => pictureQualityStore(kv, setPictureQualityState), []);
  const [faceMirror, setFaceMirrorState] = useState<FaceMirror | null>(null);
  const mirror = useMemo(() => faceMirrorStore(kv, setFaceMirrorState), []);
  const [impersonationSeen, setImpersonationSeenState] = useState("");
  const seenMark = useMemo(() => impersonationSeenStore(kv, setImpersonationSeenState), []);

  useEffect(() => {
    void store.boot();
    void pictures.boot();
    void mirror.boot();
    void seenMark.boot();
    return () => { store.dispose(); pictures.dispose(); mirror.dispose(); seenMark.dispose(); };
  }, [store, pictures, mirror, seenMark]);
  const setImpersonationSeen = useCallback((iso: string) => seenMark.set(iso), [seenMark]);
  const setFaceMirror = useCallback((m: FaceMirror | null) => mirror.set(m), [mirror]);
  const setPictureQuality = useCallback((level: ImageQualityLevel) => pictures.set(level), [pictures]);

  const setTheme = useCallback((pref: ThemePref) => store.setTheme(pref), [store]);
  /* Stable identity: the face scope machine in the world layer closes over this to drop the pin
     after a confirmed account write, and it is rebuilt per SESSION, not per render. */
  const setFacePin = useCallback((face: FaceName | null) => store.setFacePin(face), [store]);
  const setPalette = useCallback((palette: MonoPaletteSlug | null) => store.setPalette(palette), [store]);
  const pinLook = useCallback((face: FaceName) => store.setFacePin(face, true), [store]);

  const value = useMemo<Prefs>(
    () => ({
      themePref: state.themePref, setTheme, facePin: state.facePin, setFacePin, palette: state.palette, setPalette, faceOnlyHere: state.faceOnlyHere, pinLook,
      faceMirror, setFaceMirror,
      pictureQuality, setPictureQuality, impersonationSeen, setImpersonationSeen,
    }),
    [state, setTheme, setFacePin, setPalette, pinLook, faceMirror, setFaceMirror, pictureQuality, setPictureQuality, impersonationSeen, setImpersonationSeen],
  );
  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}
