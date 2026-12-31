/**
 * WHY A SCHEDULED LETTER DID NOT LEAVE is stored on the draft as the server's own sentence, and Drafts reads it out in
 * the reader's language. Every sentence the server can store has its words in both languages; one that is added
 * without them would stand in English inside a German line.
 */
import { RELEASED_ORGANIZER_SEND_SENTENCE, REMOVED_MAILBOX_SEND_SENTENCE, STAND_DOWN_SEND_SENTENCES } from "@trafficflow/db";
import {
  REPLY_TIME_PASSED_SENTENCE,
  SCHEDULED_FILES_UNREADABLE,
  SCHEDULED_FILES_UNREADABLE_KEPT,
  SCHEDULED_SEND_EXPIRED_SENTENCE,
  SCHEDULED_SEND_FAILED_BEFORE_SENTENCE,
} from "@trafficflow/services";
import { standDownReasonKeys } from "@ohmail/app-logic/drafts/stand-down";
import { expect, it } from "vitest";
import webDe from "../apps/webapp/messages/de.json";
import webEn from "../apps/webapp/messages/en.json";
import de from "../packages/app/messages/drafts.de.json";
import en from "../packages/app/messages/drafts.en.json";

const stored = [
  REPLY_TIME_PASSED_SENTENCE,
  ...Object.values(STAND_DOWN_SEND_SENTENCES),
  RELEASED_ORGANIZER_SEND_SENTENCE,
  REMOVED_MAILBOX_SEND_SENTENCE,
  SCHEDULED_FILES_UNREADABLE,
  SCHEDULED_FILES_UNREADABLE_KEPT,
  SCHEDULED_SEND_EXPIRED_SENTENCE,
  SCHEDULED_SEND_FAILED_BEFORE_SENTENCE,
];

it("every reason a scheduled letter did not leave has its words in both languages", () => {
  expect([...standDownReasonKeys.keys()].sort()).toEqual([...new Set(stored)].sort());
  for (const [sentence, key] of standDownReasonKeys) {
    const words = (shelf: object) => (shelf as Record<string, unknown>)[key];
    expect([words(en.drafts), words(webEn.drafts)], key).toEqual([sentence, sentence]);
    expect(words(de.drafts), key).toBe(words(webDe.drafts));
    expect(words(de.drafts), key).toBeTypeOf("string");
    expect(words(de.drafts), key).not.toBe(sentence);
  }
});
