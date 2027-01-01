import { describe, expect, it } from "vitest";
import { storeRefusalOf } from "../src/store-refusal.js";

/** The phone's driver wraps the library's words in its own, with its own code; the reading must not hang on node's. */
const onPhone = (words: string): Error =>
  Object.assign(new Error(`Calling the 'runSync' function has failed\nCaused by: Error code 19: ${words}`), {
    code: "ERR_INTERNAL_SQLITE_ERROR",
  });

describe("why a phone's store refused a row", () => {
  it.each([
    ["UNIQUE constraint failed: index 'tags_account_name'", { why: "taken", index: "tags_account_name" }],
    ["UNIQUE constraint failed: tags.id", { why: "taken", index: null }],
    ["FOREIGN KEY constraint failed", { why: "parent_gone", index: null }],
    ["NOT NULL constraint failed: tags.name", { why: "empty", index: null }],
    ["CHECK constraint failed: tags_name_len", null],
  ])("%s", (words, answer) => {
    expect(storeRefusalOf(onPhone(words))).toEqual(answer);
    expect(storeRefusalOf(new Error("Failed query", { cause: onPhone(words) }))).toEqual(answer);
  });
});
