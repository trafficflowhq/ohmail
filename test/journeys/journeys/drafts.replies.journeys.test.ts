import { expect } from "vitest";
import { WEB, journey, journeysOf, type Bench, type Guard } from "../bench/web.js";
import { PEOPLE } from "../vocabulary/world.js";

export const GUARDS: Guard[] = [
  { title: "A reply kept in Drafts opens in Drafts and stays there after a reload", rows: [], surfaces: WEB, needs: [] },
];

const SUBJECT = "Kiln schedule";
const WORDS = "Friday works, I will bring the glazes.";

/** A letter from Ben, and a reply to it kept in Drafts. */
async function keptReply(b: Bench) {
  const account = await b.account();
  const [letter] = await account.planter.plant({
    conversations: [{ from: PEOPLE.ben, subject: SUBJECT, text: "The next firing is on Friday.", pile: "ohbox" }],
  });
  const mailboxId = await account.planter.mailboxId();
  const seed = await b.ask(account, "POST", "/drafts", {
    session: "fresh",
    body: {
      mailboxId,
      to: [PEOPLE.ben],
      subject: `Re: ${SUBJECT}`,
      body: WORDS,
      inReplyToMessageId: letter!.messageIds[0],
    },
  });
  expect(seed.status).toBe(201);
  return account;
}

journeysOf("drafts", () => {
  journey(GUARDS[0]!, async (b) => {
    const account = await keptReply(b);
    const person = await b.person({ account });
    await person.arrive("drafts");
    await person.act("press", "conversation", { named: `${PEOPLE.ben.name}: Re: ${SUBJECT}` });
    await person.see("reply-body");
    await person.here("drafts", 2_000);
    expect(await person.text("reply-body")).toBe(WORDS);
    await person.reload();
    await person.here("drafts");
    await person.see("reply-body");
    expect(await person.text("reply-body")).toBe(WORDS);
  });
});
