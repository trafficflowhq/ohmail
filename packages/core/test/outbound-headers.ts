import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { outboundToMail } from "../src/adapters/imap.js";
import type { OutboundMessage } from "../src/adapters/imap-types.js";

export async function outboundHeaders(message: OutboundMessage): Promise<string[]> {
  const mail = outboundToMail(message, "<sketches@lume.example>", new Date());
  const raw = await new Promise<Buffer>((resolve, reject) =>
    new MailComposer(mail)
      .compile()
      .build((err: Error | null, bytes: Buffer) => (err ? reject(err) : resolve(bytes))),
  );
  return raw
    .toString()
    .split("\r\n\r\n")[0]!
    .replace(/\r\n[ \t]+/g, " ")
    .split("\r\n");
}
