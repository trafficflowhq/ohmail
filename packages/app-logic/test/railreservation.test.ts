import { expect, it } from "vitest";
import { folderCommandProblem } from "../src/folder/command-name.js";

const renaming = [{ mailboxId: "work", name: "Travel", op: { kind: "rename", to: "Trains" } }];

it("holds a name another rename already claims, and keeps the hold while the rename stands refused", () => {
  expect(folderCommandProblem(renaming, "work", "Trains")).toBe("folderNameTaken");
  const refused = [{ ...renaming[0], op: { ...renaming[0].op, error: "refused" } }];
  expect(folderCommandProblem(refused, "work", "Trains")).toBe("folderNameTaken");
});

it("reserves a pending rename's target only in that mailbox", () => {
  expect(folderCommandProblem(renaming, "home", "Trains")).toBeNull();
});
