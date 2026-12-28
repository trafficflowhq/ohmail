import { useEffect, useRef, useState } from "react";
import { folderParentOf } from "@ohmail/app-logic/lists/folders";
import { foldersOpenedKey, usePersistedIdSet } from "@ohmail/app-logic/storage/persisted-ui";
import type { StorageScope } from "@ohmail/app-logic/storage/scope";
import { localStorageDoor } from "@ohmail/app-logic/storage/durable";
import { useAccountDisplay } from "../mail-state/account-display.js";

export const ALL_FOLDERS_KEY = "all";
const storage = localStorageDoor("ui.idset");

export function useFolderBranches(
  scope: StorageScope,
  open: string | null,
  visitId: string | null,
  folders: ReadonlyMap<string, { id: string }>,
) {
  const key = scope === null ? null : foldersOpenedKey(scope);
  const opened = usePersistedIdSet(key);
  const preferences = useAccountDisplay();
  const change = preferences?.change;
  const shared = preferences?.values.folderBranches;
  const all = preferences?.values.foldersShowAll;
  useEffect(() => {
    if (!change || !key || folders.size === 0 || (shared !== undefined && all !== undefined)) return;
    const raw = storage.get(key);
    if (raw === null) return;
    let legacy: unknown;
    try {
      legacy = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(legacy) || legacy.length > 300 || legacy.some((item) => typeof item !== "string"))
      return;
    if (all === undefined && legacy.includes(ALL_FOLDERS_KEY))
      change({
        member: "foldersShowAll",
        mode: "seed",
        action: "set",
        value: true,
      });
    const keys = legacy.filter((item) => item !== ALL_FOLDERS_KEY);
    const ids = keys.flatMap((k) => folders.get(k)?.id ?? []);
    if (shared === undefined && ids.length > 0)
      change({ member: "folderBranches", mode: "seed", action: "set", value: ids });
  }, [key, change, folders, shared, all]);

  // Visiting a folder reveals its parents here. Only a deliberate toggle changes another screen.
  const { set: keepLocal } = opened;
  const parentPrefix = (path: string | null) => path?.slice(0, path.lastIndexOf("/") + 1) ?? null;
  const revealed = useRef({ visitId, prefix: parentPrefix(open) });
  const [temporary, reveal] = useState<string[]>([]);
  useEffect(() => {
    const prefix = parentPrefix(open);
    const seen = revealed.current;
    /* The same pair keeps a collapse; so does a path briefly missing on that same visit. */
    if (seen.visitId === visitId && (seen.prefix === prefix || open === null)) return;
    if (visitId === null || open === null) {
      if (seen.visitId === null) return;
      reveal([]);
      revealed.current = { visitId: null, prefix: null };
      return;
    }
    if (seen.visitId === visitId && seen.prefix === null) {
      /* Boot resolved the path for the visit already known: remember it, open nothing. */
      revealed.current = { visitId, prefix };
      return;
    }
    revealed.current = { visitId, prefix };
    const at = open.indexOf("|");
    const mailbox = open.slice(0, at);
    const parents: string[] = [];
    for (let parent = folderParentOf(open.slice(at + 1)); parent !== null; parent = folderParentOf(parent)) {
      const key = mailbox + "|" + parent;
      /* A parent that joins the map after the visit still reveals; local storage keeps only known parents. */
      if (!change && folders.has(key)) keepLocal(key, true);
      parents.push(key);
    }
    reveal(parents);
  }, [open, visitId, folders, change, keepLocal]);
  const has = (key: string) => {
    if (key === ALL_FOLDERS_KEY && typeof all === "boolean") return all;
    const id = folders.get(key)?.id;
    return (
      (id !== undefined && temporary.includes(key)) ||
      (id && Array.isArray(shared) ? shared.includes(id) : opened.has(key))
    );
  };
  const set = (key: string, on: boolean) => {
    reveal((previous) => (previous.includes(key) ? previous.filter((k) => k !== key) : previous));
    if (!change) return keepLocal(key, on);
    if (key === ALL_FOLDERS_KEY)
      return change({ member: "foldersShowAll", action: "set", value: on, mode: "edit" });
    const id = folders.get(key)?.id;
    if (id) change({ member: "folderBranches", action: on ? "expand" : "collapse", mode: "edit", value: id });
  };
  const toggle = (key: string) => set(key, !has(key));
  return { has, toggle, set };
}
