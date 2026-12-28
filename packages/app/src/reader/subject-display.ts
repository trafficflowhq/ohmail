import { useDisplayChoice } from "@ohmail/app-logic/consent";
import { localStorageDoor } from "@ohmail/app-logic/storage/durable";
import { type StorageScope } from "@ohmail/app-logic/storage/scope";
import { subjectDisplayKey, useStoredSnapshot } from "@ohmail/app-logic/storage/persisted-ui";

export type SubjectDisplay = "head" | "each";

const storage = localStorageDoor("reader.subject");

export function readSubjectDisplay(scope: StorageScope): SubjectDisplay {
  return storage.get(subjectDisplayKey(scope)) === "each" ? "each" : "head";
}

export function writeSubjectDisplay(scope: StorageScope, display: SubjectDisplay): void {
  storage.set(subjectDisplayKey(scope), display);
}

export function useEachSubject(scope: StorageScope) {
  const display = useStoredSnapshot<SubjectDisplay>(
    subjectDisplayKey(scope),
    () => readSubjectDisplay(scope),
    "head",
  );
  return useDisplayChoice("subjectHeading", display)[0] === "each";
}
