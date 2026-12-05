import { useEffect, useRef } from "react";
import { folderParentOf } from "@ohmail/app-logic/lists/folders";
import { foldersOpenedKey, usePersistedIdSet } from "@ohmail/app-logic/storage/persisted-ui";
import type { StorageScope } from "@ohmail/app-logic/storage/scope";

/** All folders' own fold, kept with the branches: no folder's key (`mailboxId|path`) is this. */
export const ALL_FOLDERS_KEY = "all";

/**
 * The branches a person opened, and All folders, kept on this device per account. A folder a person goes to opens
 * the way to it, once, as they arrive: a branch they shut stays shut, also across a reload with that folder open.
 */
export function useFolderBranches(
  scope: StorageScope,
  open: string | null,
  visitId: string | null,
  folders: ReadonlyMap<string, unknown>,
) {
  const opened = usePersistedIdSet(scope === null ? null : foldersOpenedKey(scope));
  /* The folder the page opened with needs no way opened: what the person left open or shut stands. */
  const revealed = useRef(visitId);
  const { set } = opened;
  useEffect(() => {
    if (visitId === null) {
      revealed.current = null;
      return;
    }
    if (open === null || revealed.current === visitId) return;
    revealed.current = visitId;
    const at = open.indexOf("|");
    const mailbox = open.slice(0, at);
    for (let parent = folderParentOf(open.slice(at + 1)); parent !== null; parent = folderParentOf(parent)) {
      const key = `${mailbox}|${parent}`;
      if (folders.has(key)) set(key, true);
    }
  }, [open, visitId, folders, set]);
  const has = opened.has;
  const toggle = (key: string) => set(key, !has(key));
  return { has, toggle, set };
}
