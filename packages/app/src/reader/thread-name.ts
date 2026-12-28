/**
 * What a conversation's scrolling column is named for the keyboard: the thread's subject, or the count of its
 * letters where the subject holds no readable words.
 */
import { drawsNoWords } from "@ohmail/app-logic/reader";
import type { Text } from "../text/index.js";

export function threadName(
  shown: boolean,
  subject: string,
  count: number,
  text: (namespace: string) => Text,
): string | undefined {
  if (!shown) return undefined;
  return drawsNoWords(subject) ? text("message")("rowThread", { count }) : subject;
}
