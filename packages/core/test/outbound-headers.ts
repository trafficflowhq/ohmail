import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { outboundToMail } from "../src/adapters/imap.js";
import type { OutboundMessage } from "../src/adapters/imap-types.js";

export function outboundBytes(message: OutboundMessage, id: string, date: Date): Promise<Buffer> {
  const mail = outboundToMail(message, id, date);
  return new MailComposer({ ...mail, disableFileAccess: true, disableUrlAccess: true }).compile().build();
}

export async function outboundHeaders(message: OutboundMessage): Promise<string[]> {
  const raw = await outboundBytes(message, "<sketches@lume.example>", new Date());
  return raw
    .toString()
    .split("\r\n\r\n")[0]!
    .replace(/\r\n[ \t]+/g, " ")
    .split("\r\n");
}
