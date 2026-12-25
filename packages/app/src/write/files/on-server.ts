/** What the server holds of a letter's files, for its tiles and the look at one. */
import type { ComposeAttachment } from "@ohmail/wire";
import { useEffect, useMemo, useState } from "react";
import { serverFileOf, type LetterFiles } from "@ohmail/app-logic/write/files";
import type { Writing } from "../ports.js";

/** One that is still on its way from another device holds the letter, and is said, as one still being read here is. */
export function useWithWaiting(picked: LetterFiles, waiting: readonly string[] | undefined): LetterFiles {
  return useMemo(
    () => (waiting?.length ? { ...picked, attaching: [...picked.attaching, ...waiting] } : picked),
    [picked, waiting],
  );
}

export function attachmentBlob(file: ComposeAttachment, type = file.contentType): Blob | undefined {
  try {
    const bytes = Uint8Array.from(atob(file.contentBase64), (char) => char.charCodeAt(0));
    return new Blob([bytes], { type: type.split(";")[0]?.trim().toLowerCase() });
  } catch {
    return undefined;
  }
}

/** A file's bytes for a look: at hand, or fetched from the account's server while the look stands. `null`: they could not be had. */
export function useFileBlob(
  file: ComposeAttachment,
  wanted: boolean,
  fetch: NonNullable<Writing["composeFiles"]>["fetch"] | undefined,
): Blob | null | undefined {
  const away = serverFileOf(file)?.here === false;
  const here = useMemo(() => (wanted && !away ? attachmentBlob(file) : undefined), [file, wanted, away]);
  const [got, setGot] = useState<{ file: ComposeAttachment; blob: Blob | null } | null>(null);
  useEffect(() => {
    if (!wanted || !away || fetch === undefined) return;
    const stop = new AbortController();
    fetch(file, stop.signal).then(
      (bytes) => {
        if (!stop.signal.aborted)
          setGot({
            file,
            blob: new Blob([bytes as BlobPart], {
              type: file.contentType.split(";")[0]?.trim().toLowerCase(),
            }),
          });
      },
      () => {
        if (!stop.signal.aborted) setGot({ file, blob: null });
      },
    );
    return () => stop.abort();
  }, [file, wanted, away, fetch]);
  return away ? (got?.file === file ? got.blob : undefined) : here;
}
