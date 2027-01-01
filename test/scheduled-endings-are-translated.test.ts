/**
 * WHY A SCHEDULED LETTER DID NOT LEAVE is stored on the draft as the server's own sentence, and Drafts reads it out in
 * the reader's language. Every fixed sentence the server can store has its words in both languages; one that is added
 * without them would stand in English inside a German line. Those with a time, a size or a port in them have none.
 */
import { RELEASED_ORGANIZER_SEND_SENTENCE, REMOVED_MAILBOX_SEND_SENTENCE, STAND_DOWN_SEND_SENTENCES } from "@trafficflow/db";
import {
  REPLY_TIME_PASSED_SENTENCE,
  SCHEDULED_FILES_UNREADABLE,
  SCHEDULED_FILES_UNREADABLE_KEPT,
  SCHEDULED_SEND_EXPIRED_SENTENCE,
  SCHEDULED_SEND_FAILED_BEFORE_SENTENCE,
  SEND_FAILED_SENTENCE,
  SEND_TIMEOUT_SENTENCE,
  SEND_NOT_SECURED_SENTENCE,
  SEND_LOGIN_REFUSED_SENTENCE,
  SEND_UNREACHABLE_SENTENCE,
  SEND_BUSY_SENTENCE,
  SEND_UPLOAD_DROPPED_SENTENCE,
  SEND_REFUSED_BY_SERVER_SENTENCE,
  SEND_MAILBOX_DISABLED_SENTENCE,
} from "@trafficflow/services";
import {
  HOST_REFUSED_SENTENCES,
  MAILBOX_NOT_SIGNED_IN_SENTENCE,
  PLAINTEXT_REFUSED_SENTENCES,
  SMTP_NOT_SETTLED_SENTENCE,
} from "@trafficflow/api";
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
  SEND_FAILED_SENTENCE,
  SEND_TIMEOUT_SENTENCE,
  SEND_NOT_SECURED_SENTENCE,
  SEND_LOGIN_REFUSED_SENTENCE,
  SEND_UNREACHABLE_SENTENCE,
  SEND_BUSY_SENTENCE,
  SEND_UPLOAD_DROPPED_SENTENCE,
  SEND_REFUSED_BY_SERVER_SENTENCE,
  SEND_MAILBOX_DISABLED_SENTENCE,
  SMTP_NOT_SETTLED_SENTENCE,
  MAILBOX_NOT_SIGNED_IN_SENTENCE,
  ...Object.values(HOST_REFUSED_SENTENCES),
  ...Object.values(PLAINTEXT_REFUSED_SENTENCES),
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
