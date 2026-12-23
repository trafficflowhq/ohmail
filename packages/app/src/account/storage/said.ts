import type { Text } from "../../text/index.js";
import type { GatedRefusal } from "../gated.js";
import type { StorageWord } from "../contract.js";
import type { StorageFigures } from "./model.js";

/** From 80 percent the share, at the limit "Full"; below, nothing. */
export function tagSaid(t: Text, tag: StorageFigures["tag"]): string | undefined {
  if (tag === null) return undefined;
  return tag.kind === "full" ? t("storageTagFull") : t("storageTagPercent", { percent: tag.percent });
}

/** The sentences a refused change is said by: the shipped card's own, by the door's word. */
export interface RefusalWords {
  readonly settings: Text;
  readonly accessLock: Text;
}

/**
 * Why the change did not leave. An address not confirmed yet has its own sentence; anything else, a second refusal
 * after the factor among it, is "could not open", as the shipped card says it (never "sign in again" here).
 */
export function refusalSaid(words: RefusalWords, refusal: GatedRefusal<StorageWord>): string {
  if (refusal.word === "said") return refusal.said;
  return refusal.word === "unverified"
    ? words.accessLock("mintUnverified")
    : words.settings("storageChangeFailed");
}
