"use client";

import { useAccountDisplay } from "../../mail-state/account-display.js";
import { useLayoutEffect, useReducer, useRef, useState } from "react";
import { newFaceEdits, type ApplyFaceAllDevices, type FaceEdits } from "../general/boot-face.js";
import type { GeneralModel } from "../general/index.js";
import { useTheme, type FaceName } from "@ohmail/ui/theme";
import type { ToastFn } from "@ohmail/app-logic/press/report";

export interface FaceSettingsProps {
  accountWrite: { apply: ApplyFaceAllDevices; captureOwner: () => () => boolean } | null;
  holdForAccount?: (face: FaceName) => void;
  edits?: FaceEdits;
}

/** The pane may switch language while a write is pending, so a late refusal is told in the words open now. */
function useLatestWords(words: () => string): () => string {
  const latest = useRef(words);
  useLayoutEffect(() => {
    latest.current = words;
  }, [words]);
  return () => latest.current();
}

/** The shared pointer is not state, so a redraw carries its landing to the pane. */
function useLandingRedraw(pending: Promise<void> | null, redraw: () => void): void {
  useLayoutEffect(() => {
    if (pending === null) return;
    let mounted = true;
    const done = () => {
      if (mounted) redraw();
    };
    pending.then(done, done);
    return () => {
      mounted = false;
    };
  }, [pending, redraw]);
}

export function useFaceSettings(
  { accountWrite, holdForAccount, edits: shared }: FaceSettingsProps,
  failed: () => string,
  report: ToastFn,
): GeneralModel["look"] {
  const preferences = useAccountDisplay();
  const {
    face,
    resolved,
    facePreference,
    deviceFaceExplicit,
    accountFace,
    setFace,
    adoptAccountFace,
    palette,
    setPalette,
    monoFollows,
    layoutEnabled,
  } = useTheme();
  const failWords = useLatestWords(failed);
  const [localEdits] = useState(newFaceEdits);
  const edits = shared ?? localEdits;
  const pending = edits.pending;
  const saving = pending !== null;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useLandingRedraw(pending, redraw);
  /* "Applies on all your devices" may only be claimed when the account really governs this
     device: the stored account face matches AND no device pin outranks it. */
  const accountGoverns = accountFace === face && facePreference === null;
  const pin = () => {
    if (!saving && edits.pending === null) setFace(face, true);
  };

  const writeAccount = (
    { apply, captureOwner }: NonNullable<FaceSettingsProps["accountWrite"]>,
    submitted: FaceName,
  ): void => {
    const stillOwns = captureOwner();
    if (!stillOwns()) return;
    const prior = edits.pending;
    if (prior === null) {
      edits.confirmed = accountFace;
      edits.pin = facePreference;
      edits.pinExplicit = deviceFaceExplicit;
    }
    edits.chosen = submitted;
    adoptAccountFace(submitted);
    setFace(null);
    const write = async (): Promise<void> => {
      if (edits.pending === null || !stillOwns()) return;
      try {
        const stored = await apply(submitted);
        if (edits.pending === null || !stillOwns()) return;
        edits.confirmed = stored;
        edits.pin = null;
        edits.pinExplicit = false;
        if (edits.pending === work) adoptAccountFace(stored);
      } catch {
        if (edits.pending !== work || !stillOwns()) return;
        adoptAccountFace(edits.confirmed);
        setFace(edits.pin, edits.pinExplicit);
        report(failWords());
      } finally {
        if (edits.pending === work) {
          edits.pending = null;
          edits.chosen = null;
        }
      }
    };
    const work: Promise<void> = (prior ?? Promise.resolve()).then(write);
    edits.pending = work;
    redraw();
  };

  return {
    face,
    scheme: resolved,
    follows: monoFollows,
    /* Only the palette name travels. */
    palette: layoutEnabled
      ? {
          value: palette,
          set(next) {
            if (next === palette) return;
            if (!deviceFaceExplicit)
              preferences?.change(
                next === null
                  ? { member: "palette", action: "reset", mode: "edit" }
                  : { member: "palette", action: "set", mode: "edit", value: next },
              );
            setPalette(next);
          },
        }
      : null,
    set(next) {
      if (next === face) return;
      if (deviceFaceExplicit) {
        setFace(next, true);
      } else if (accountWrite === null) {
        setFace(next);
        holdForAccount?.(next);
      } else {
        writeAccount(accountWrite, next);
      }
    },
    scope:
      accountWrite === null
        ? null
        : accountGoverns
          ? { governs: "all", busy: saving, pin }
          : {
              governs: accountFace === null && facePreference === null ? "default" : "device",
              busy: saving,
              pin,
              applyAll() {
                if (!saving) writeAccount(accountWrite, face);
              },
            },
  };
}
