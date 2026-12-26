/**
 * General's registered states, as models: the states page draws each over the fake host by its address
 * (`screen=settings&sec=general`). Verbs do nothing; a state is a picture of one moment.
 */
import type { GeneralModel, LookFace } from "./model.js";

const still = () => undefined;
const kept = () => Promise.resolve();

export function generalState(
  at: { face?: LookFace; scheme?: "light" | "dark"; palette?: string | null; follows?: boolean } = {},
): GeneralModel {
  return {
    language: { value: "en", choices: ["en", "de"], local: false, busy: false, set: kept },
    theme: { value: at.scheme === "dark" ? "dark" : "light", set: still },
    look: {
      face: at.face ?? "paper",
      scheme: at.scheme ?? "light",
      set: still,
      scope: { governs: "all" },
      follows: at.follows ?? false,
      palette: { value: at.palette ?? null, set: still },
    },
    textSize: { value: 100, choices: [90, 100, 110, 125, 150], set: still },
    threadOrder: { value: "bottom", set: still },
    subject: { value: "head", set: still },
    mailboxChip: { value: false, set: still },
    trashInSidebar: { value: false, set: still },
    imageQuality: { value: "medium", choices: ["low", "medium", "high", "original"], set: still },
    afterVerb: { value: "advance", choices: ["advance", "stay", "close"], set: still },
    images: { blocked: false, fromComputer: false, set: kept },
    pixels: { blocked: true, fromComputer: false, set: kept },
    defaultMail: null,
  };
}

/** The registry's General states by their `state=` word ("" is the section at rest). */
export const GENERAL_STATES: Readonly<Record<string, () => GeneralModel>> = {
  "": () => generalState(),
  /** Mono worn with a palette chosen: the palette row under the looks. */
  mono: () => generalState({ face: "mono", palette: "everforest" }),
  /** Mono following the desktop theme (the desktop app on an Omarchy system): the tile says so, no palettes. */
  follows: () => generalState({ face: "mono", follows: true }),
};
