import { describe, expect, it } from "vitest";
import { MessageService } from "../src/index.js";
import { materializeMessages } from "../src/dto/materialize.js";
import { makeCtx, seedMessage } from "./helpers.js";

/**
 * `MessageDTO.filedInAt` ON EITHER STORE: the server's and the device's (`test:sqlite` runs this file on SQLite, where
 * the phone and the desktop materialize the same rows). A move into the Ohbox gives the letter the move's instant; a
 * letter that arrived in the Ohbox, and one filed elsewhere, carry none.
 */
describe("when a move filed a letter into the Ohbox", () => {
  it("is the move's instant, on the letter it filed and on no other", async () => {
    const at = new Date(Date.UTC(2026, 11, 7, 18, 23, 8));
    const w = await makeCtx(at);
    const held = await seedMessage(w.db, w.accountId, w.mailboxId, { folder: "ohmail/Screener" });
    const arrived = await seedMessage(w.db, w.accountId, w.mailboxId, { folder: "INBOX", from: "lena@colleague.test" });
    const news = await seedMessage(w.db, w.accountId, w.mailboxId, { folder: "ohmail/Screener", from: "list@news.test" });
    // The change row's instant is the store's own clock at the write.
    const before = Date.now() - 1000;
    await new MessageService().move(w.ctx, held, { folder: "INBOX" });
    const after = Date.now() + 1000;
    await new MessageService().move(w.ctx, news, { folder: "ohmail/News" });
    const dtos = await materializeMessages(w.db, w.accountId, [held, arrived, news]);
    expect(dtos.get(held)?.folder).toBe("INBOX");
    const filed = Date.parse(dtos.get(held)?.filedInAt ?? "");
    expect(filed, "filed in by the move").toBeGreaterThanOrEqual(before);
    expect(filed).toBeLessThanOrEqual(after);
    expect("filedInAt" in dtos.get(arrived)!, "arrived in the Ohbox").toBe(false);
    expect("filedInAt" in dtos.get(news)!, "filed elsewhere").toBe(false);
  });
});
