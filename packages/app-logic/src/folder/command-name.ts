import { folderNameError } from "@trafficflow/core/folder-name";
import type { FolderEntity } from "@ohmail/wire";

const problem = {
  empty: "folderNameEmpty",
  spaces: "folderNameSpaces",
  control: "folderNameChars",
  wildcard: "folderNameChars",
  long: "folderNameLong",
  reserved: "folderNameReserved",
} as const;

/** The server's name rules, and names still held by this mailbox's mirror, a failed create, or a rename in flight (old name and commanded target). */
export function folderCommandProblem(
  folders: readonly (Pick<FolderEntity, "mailboxId" | "name"> & { op?: { kind: string; to?: string } })[],
  mailboxId: string,
  path: string,
): string | null {
  const issue = folderNameError(path);
  if (issue !== null) return problem[issue];
  return folders.some(
    (folder) =>
      folder.mailboxId === mailboxId &&
      (folder.name === path || (folder.op?.kind === "rename" && folder.op.to === path)),
  )
    ? "folderNameTaken"
    : null;
}
