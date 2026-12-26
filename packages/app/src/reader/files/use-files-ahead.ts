import { useEffect } from "react";
import { NONE } from "../../host/index.js";
import type { ReaderParts } from "../ports.js";

/** The one letter a person reads may have its files loaded before a press; no other letter of the column asks. */
export function useFilesAhead({ files }: Pick<ReaderParts, "files">, messageId: string, read: boolean): void {
  const readAhead = files === NONE || !read ? undefined : files.readAhead;
  useEffect(() => readAhead?.(messageId), [readAhead, messageId]);
}
