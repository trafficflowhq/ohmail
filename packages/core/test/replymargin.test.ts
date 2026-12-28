import { describe, it, expect } from "vitest";
import { normalizeMime, itipReplyByHeaders } from "../src/mime.js";

/**
 * A multipart meeting reply whose `method=` parameter is quoted WITH padding inside the quotes
 * (`method=" REPLY "`). Some clients send it that way; the stored part type must keep the method,
 * so the reply is still recognised. A value with internal whitespace or junk is not a method and
 * keeps the base type alone.
 */
function replyEml(methodValue: string): string {
  return [
    "Message-ID: <Reply-Margin@Example.com>",
    "From: Mila <mila@example.com>",
    "To: mila@lichtgrat.example",
    "Subject: Event accepted: Sync",
    "MIME-Version: 1.0",
    "Content-Type: multipart/mixed; boundary=b",
    "",
    "--b",
    "Content-Type: text/plain",
    "",
    "Update",
    "--b",
    `Content-Type: text/calendar; method=${methodValue}`,
    'Content-Disposition: attachment; filename="reply.ics"',
    "",
    "BEGIN:VCALENDAR",
    "METHOD:REPLY",
    "END:VCALENDAR",
    "--b--",
    "",
  ].join("\r\n");
}

describe("a meeting reply whose method parameter carries padding inside its quotes", () => {
  it("stores the uppercased token and reads as an iTIP reply", async () => {
    const msg = await normalizeMime(replyEml('" REPLY "'));
    expect(msg.attachments).toHaveLength(1);
    expect(msg.attachments[0]!.contentType).toBe("text/calendar; method=REPLY");
    expect(itipReplyByHeaders(msg)).toBe(true);
  });

  it("keeps the base type alone for a value with internal whitespace or junk", async () => {
    const msg = await normalizeMime(replyEml('"RE PLY;x"'));
    expect(msg.attachments).toHaveLength(1);
    expect(msg.attachments[0]!.contentType).toBe("text/calendar");
    expect(itipReplyByHeaders(msg)).toBe(false);
  });
});