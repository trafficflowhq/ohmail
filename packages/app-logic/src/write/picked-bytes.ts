import type { ComposeAttachment } from "@ohmail/wire";
import type { ImageQualityLevel } from "@ohmail/client-engine";
import type { Pictures } from "./file-rules.js";

/**
 * Each admitted file's PICKED bytes, by the attachment object, at module scope: the list outlives the screen (the
 * composition keeps it), so a quality move after a return to the letter still finds them. Weak: a removed file or a
 * closed letter lets its bytes go; a list restored without bytes has none and is left as it is.
 */
export const SOURCES = new WeakMap<
  ComposeAttachment,
  { blob: Blob; original?: string; level: ImageQualityLevel }
>();

/** One picked file, before and after a quality move. */
export const samePick = (a: ComposeAttachment, b: ComposeAttachment): boolean => {
  const blob = SOURCES.get(a)?.blob;
  return blob !== undefined && blob === SOURCES.get(b)?.blob;
};

export async function encode(
  source: Blob,
  pictures: Pictures,
  level: ImageQualityLevel,
): Promise<{ blob: Blob; contentType: string }> {
  if (pictures === "none") return { blob: source, contentType: source.type || "application/octet-stream" };
  return pictures.compress(source, level);
}
