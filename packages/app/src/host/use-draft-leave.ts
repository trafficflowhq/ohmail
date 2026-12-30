import { useLayoutEffect, useRef, useState } from "react";
import type { AskLeave } from "./device.js";

type LeaveQuestion = (ask: AskLeave) => () => void;
type Choice = { leave: Parameters<AskLeave>[0]; physical: Parameters<AskLeave>[1] };

/** The saved row decides when the question is released. A write in progress has not confirmed it. */
export function useDraftLeave(
  dirty: boolean,
  holdLeave: LeaveQuestion,
  revision: unknown,
  refusal: unknown = null,
  saving = false,
) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const hold = useRef(holdLeave);
  hold.current = holdLeave;
  const savingNow = useRef(saving);
  savingNow.current = saving;
  const physicalChoice = useRef<Choice["physical"]>(undefined);
  const lastRevision = useRef(revision);
  /** The leave that waits for a save: one asked for in its question, or one held while a save runs. An edit made meanwhile takes it back. */
  const afterSave = useRef<Choice["leave"] | null>(null);
  const stillDirty = useRef(dirty);
  stillDirty.current = dirty;
  useLayoutEffect(() => {
    if (Object.is(lastRevision.current, revision)) return;
    lastRevision.current = revision;
    if (dirty) afterSave.current = null;
    physicalChoice.current?.keep();
    physicalChoice.current = undefined;
  }, [revision, dirty]);
  // The save the leave waited for was refused: the person stays, and a later step does not carry them off.
  useLayoutEffect(() => {
    if (refusal) afterSave.current = null;
  }, [refusal]);
  useLayoutEffect(() => {
    if (!dirty) {
      setChoice(null);
      return;
    }
    let detach = () => {};
    const release = hold.current((leave, physical) => {
      detach();
      // A save under way holds the press: the page goes once the saved row holds the edit.
      if (savingNow.current && !physical) {
        afterSave.current = leave;
        return;
      }
      if (physicalChoice.current !== physical) physicalChoice.current?.keep();
      physicalChoice.current = physical;
      afterSave.current = null;
      const incoming = { leave, physical };
      const cancel = () => setChoice((current) => (current === incoming ? null : current));
      if (physical?.signal.aborted) return setChoice(null);
      physical?.signal.addEventListener("abort", cancel, { once: true });
      detach = () => physical?.signal.removeEventListener("abort", cancel);
      setChoice(incoming);
    });
    return () => {
      physicalChoice.current?.keep();
      physicalChoice.current = undefined;
      detach();
      // The hold answers a leave only while it stands, so the one that waited for the save goes before the release.
      if (!stillDirty.current) afterSave.current?.();
      afterSave.current = null;
      release();
    };
  }, [dirty]);
  return {
    leaving: choice !== null,
    keep: () => {
      setChoice(null);
      choice?.physical?.keep();
    },
    /** Saves first; the page is left once the saved row holds the edit. A window that closes stays open instead. */
    saveFirst: (save: () => void) => {
      if (!choice) return;
      setChoice(null);
      if (choice.physical) choice.physical.keep();
      else afterSave.current = choice.leave;
      save();
    },
    discard: (drop: () => void) => {
      if (!choice || choice.physical?.signal.aborted) return;
      setChoice(null);
      if (choice.physical) choice.leave(drop);
      else {
        drop();
        choice.leave();
      }
    },
  };
}
