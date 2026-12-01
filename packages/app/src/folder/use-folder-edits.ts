/** The rail's folder names being typed (New folder, New subfolder, Rename) and the delete's question. */
import type { FolderEntity } from "@ohmail/wire";
import { useRef, useState } from "react";
import { folderCommandProblem, folderCommands } from "@ohmail/app-logic/folder";
import type { FolderSummaryWire } from "../host/index.js";
import type { Text } from "../text/index.js";
import { folderNameForm, type FolderCommands } from "./FolderRailPrompts.js";

export type NameEdit = {
  mailbox: string;
  parent: string | null;
  folder?: FolderEntity;
  value: string;
};

type DeleteAsk = {
  folder: FolderEntity;
  request: object;
  counts?: Awaited<ReturnType<FolderSummaryWire>>;
};

export function useFolderEdits({
  folders,
  writable,
  branches,
  rail,
  fromShelf,
  setFind,
  setAll,
  setMenu,
}: {
  folders: readonly FolderEntity[];
  writable?: FolderCommands;
  branches: { has: (key: string) => boolean; toggle: (key: string) => void };
  rail: Text;
  fromShelf?: true;
  setFind: (value: string) => void;
  setAll: (value: boolean) => void;
  setMenu: (menu: null) => void;
}) {
  const [nameEdit, setNameEdit] = useState<NameEdit | null>(null);
  const countRequest = useRef<object | null>(null);
  const [asking, setAsking] = useState<DeleteAsk | null>(null);
  const closeAsk = () => {
    countRequest.current = null;
    setAsking(null);
  };
  const mayEdit = (id: string) => writable?.mailboxes.some((mailbox) => mailbox.id === id) === true;
  const beginName = (next: NameEdit) => {
    if (fromShelf) setFind("");
    setNameEdit(next);
    setAll(true);
    setMenu(null);
  };
  const pathOf = (edit: NameEdit, leaf: string) => (edit.parent === null ? leaf : `${edit.parent}/${leaf}`);
  /* What stands against a name, said under the line as it is typed: nothing for an unchanged rename. */
  const problemOf = (edit: NameEdit, name: string): string | undefined => {
    const path = pathOf(edit, name.trim());
    if (name.trim().length === 0 || edit.folder?.name === path) return undefined;
    const problem = folderCommandProblem(folders, edit.mailbox, path);
    return problem === null ? undefined : rail(problem);
  };
  const commitName = (edit: NameEdit) => {
    if (!writable || !mayEdit(edit.mailbox)) return;
    const leaf = edit.value.trim();
    const path = pathOf(edit, leaf);
    if (leaf.length === 0 || edit.folder?.name === path) {
      setNameEdit(null);
      return;
    }
    if (problemOf(edit, leaf) !== undefined) return;
    setNameEdit(null);
    if (edit.folder) writable.run(folderCommands.rename(edit.folder.id, path), edit.folder);
    else {
      if (edit.parent !== null && !branches.has(`${edit.mailbox}|${edit.parent}`))
        branches.toggle(`${edit.mailbox}|${edit.parent}`);
      writable.run(folderCommands.create(edit.mailbox, path));
    }
  };
  const askDelete = (folder: FolderEntity) => {
    if (!writable || !mayEdit(folder.mailboxId) || folder.op !== undefined) return;
    setMenu(null);
    const request = {};
    countRequest.current = request;
    setAsking({ folder, request });
    void Promise.resolve()
      .then(() => writable.summary(folder.id))
      .catch(() => null)
      .then((counts) => {
        if (countRequest.current === request) setAsking({ folder, request, counts });
      });
  };
  const form = (edit: NameEdit) =>
    folderNameForm({
      edit,
      rail,
      problem: (name) => problemOf(edit, name),
      commit: (value) => commitName({ ...edit, value }),
      close: () => setNameEdit(null),
    });
  return {
    nameEdit,
    form,
    mayEdit,
    beginName,
    askDelete,
    closeAsk,
    asking,
    isCurrent: ({ request }: DeleteAsk) => countRequest.current === request,
  };
}

export type FolderRailEdits = ReturnType<typeof useFolderEdits>;
