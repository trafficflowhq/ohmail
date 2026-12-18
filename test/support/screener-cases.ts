import type { Folder } from "@ohmail/wire";

export const gate = "ohmail/Screener";
const inbox = "INBOX";
const news = "ohmail/News";
const receipts = "ohmail/Receipts";
const denied = "ohmail/Screened";
const spam = "ohmail/Quarantine";
export const now = new Date(Date.UTC(2026, 8, 20));
export const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);

export interface Letter {
  folder?: Folder;
  age?: number | null;
  recorded?: number;
  arrival?: number | null;
  unread?: boolean;
  decided?: boolean;
  moveToGate?: "reader" | "restore" | "undo";
  share?: boolean;
  held?: boolean;
  claim?: "ingest" | "backfill" | "legacy";
  failed?: boolean;
}

export interface Arrival {
  service: "drive" | "transfer" | "impostor";
  written?: boolean;
  learned?: "same" | "other" | "disabled" | "automatic";
  reply?: "double" | "other" | "missing";
  signature?: "fail" | "untrusted";
  expected: Folder;
}

export interface Scenario extends Letter {
  sibling?: Letter;
  rule?: Folder;
  domain?: boolean;
  disabled?: boolean;
  promoted?: boolean;
  contact?: boolean;
  review?: boolean;
  own?: boolean;
  importAge?: number | null;
  scope?: "all_time" | "rolling";
  days?: number;
  ingest?: Arrival;
  advice?: "group" | "pitch";
  direct?: {
    subject: string;
    snippet: string;
    name?: string;
    expected: "decline" | "recap" | "reply" | "personal" | "family";
    prior?: "pitch" | "sent" | "spoof" | "filed";
  };
}

// Place before a store page is available, then the physical representative on that page.
type Row = [string, Scenario, Folder | null, string, ("letter" | "sibling" | null)];
const old = { age: 90 };
const share = { share: true };
const live = { ...share, held: true };
const retired = { ...old, ...share };
const claim = { claim: "ingest" } as const;
const learned = { service: "transfer", learned: "same", expected: inbox } as const;
const verified = { service: "drive", written: true, expected: inbox } as const;

function direct(title: string, subject: string, snippet: string,
  expected: NonNullable<Scenario["direct"]>["expected"] = "decline", name = "Robin Fern",
  prior?: NonNullable<Scenario["direct"]>["prior"]): Row {
  return [title, { direct: { subject, snippet, name, expected, prior } }, gate, "active", "letter"];
}

export const cases: Row[] = [
  ["first contact", {}, gate, "active", "letter"],
  ["unread stranger", { unread: true }, gate, "active", "letter"],
  ["failed authentication", { failed: true }, gate, "active", "letter"],
  ["first import, fresh", { importAge: null }, gate, "active", "letter"],
  ["first import, old", { ...old, importAge: null }, null, "dormant", null],
  ["old mail", old, null, "dormant", null],
  ["old unread after baseline", { ...old, unread: true }, null, "dormant", null],
  ["old unread before baseline", { ...old, unread: true, scope: "rolling" }, gate, "active", "letter"],
  ["old read before baseline", { ...old, scope: "rolling" }, null, "dormant", null],
  ["whole mailbox", { ...old, scope: "all_time" }, gate, "active", "letter"],
  ["on the cut", { age: 60 }, gate, "active", "letter"],
  ["before the cut", { age: 61 }, null, "dormant", null],
  ["short window", { days: 3, age: 4 }, null, "dormant", null],
  ["long window", { days: 120, ...old }, gate, "active", "letter"],
  ["missing date, recent recording", { age: null }, gate, "active", "letter"],
  ["missing date, old recording", { age: null, recorded: 90 }, null, "dormant", null],
  ["new arrival with old header", { ...old, recorded: 0, arrival: 0 }, gate, "active", "letter"],
  ["old header during import", { ...old, recorded: 0, arrival: 0, importAge: null }, null, "dormant", null],
  ["arrival exactly at import", { ...old, recorded: 0, arrival: 0, importAge: 0 }, null, "dormant", null],
  ["ordinary sender active in News", { ...old, sibling: { folder: news } }, null, "dormant", null],
  ["no arrival cannot revive an old bill", { ...old, arrival: null, recorded: 0, importAge: 1, sibling: { folder: news } }, null, "dormant", null],
  ["ordinary sender active in receipts", { ...old, sibling: { folder: receipts } }, null, "dormant", null],
  ["ordinary sender active in Inbox", { ...old, sibling: { folder: inbox, decided: true } }, null, "dormant", null],
  ["Spam does not make a sender active", { ...old, sibling: { folder: spam } }, null, "dormant", null],
  ["reader adopts an Inbox move to the Screener", { moveToGate: "reader" }, gate, "active", "letter"],
  ["reader adopts a hold for missing confirmation", { moveToGate: "reader", held: true, failed: true }, gate, "individual", "letter"],
  ["Trash restore returns a new hold to Waiting", { moveToGate: "restore" }, gate, "active", "letter"],
  ["Undo returns a new hold to Waiting", { moveToGate: "undo", held: true }, gate, "individual", "letter"],
  ["a stored move stamp still permits an ordinary hold", { decided: true }, gate, "active", "letter"],
  ["a stored move stamp still permits a routing review", { decided: true, review: true }, gate, "review", "letter"],
  ["a stamped hold can represent its sender", { decided: true, sibling: { age: 1 } }, gate, "active", "letter"],
  ["an expired stamped hold stays retired", { ...old, decided: true }, null, "dormant", null],
  ["a stamp cannot revive an expired hold beside fresh mail", { ...old, decided: true, sibling: {} }, null, "dormant", "sibling"],
  ["a relay decision still retires a service letter", { decided: true, sibling: { ...share, folder: inbox, decided: true } }, null, "decided-relay", null],
  ["decided Inbox letter beside new mail", { folder: inbox, decided: true, ...old, sibling: {} }, inbox, "decided", "sibling"],
  ["old held share during import", { ...retired, held: true, importAge: null }, null, "retired-relay", null],
  ["fresh share during import", { ...live, importAge: null }, gate, "individual", "letter"],
  ["old share admitted by all time", { ...retired, scope: "all_time" }, gate, "active", "letter"],
  ["ordinary sender with newer letter", { ...old, sibling: {} }, null, "dormant", "sibling"],
  ["admitted sender still physically held", { rule: inbox }, gate, "rule", null],
  ["admission does not move old mail", { ...old, rule: inbox }, gate, "rule", null],
  ["domain admission", { rule: news, domain: true }, gate, "rule", null],
  ["sender declined", { rule: denied }, denied, "rule", null],
  ["domain declined", { rule: spam, domain: true }, spam, "rule", null],
  ["disabled denial", { rule: denied, disabled: true }, gate, "active", "letter"],
  ["explicitly keep asking", { rule: gate }, gate, "active", "letter"],
  ["own writing", { own: true }, inbox, "own", null],
  ["failed own claim", { own: true, failed: true }, gate, "own", null],
  ["filed News", { folder: news }, news, "filed", null],
  ["filed receipt", { folder: receipts, ...old }, receipts, "filed", null],
  ["filed Spam", { folder: spam }, spam, "filed", null],
  ["filed decline", { folder: denied }, denied, "filed", null],
  ["undecided Inbox", { folder: inbox }, gate, "active", null],
  ["decided Inbox", { folder: inbox, decided: true }, inbox, "decided", null],
  ["a denial cannot move a decided letter", { folder: inbox, decided: true, rule: denied }, inbox, "decided", null],
  ["old Inbox", { folder: inbox, ...old }, null, "dormant", null],
  ["old share", retired, null, "retired-relay", null],
  ["old unread share", { ...retired, unread: true }, null, "retired-relay", null],
  ["old share with a service rule", { ...retired, rule: inbox }, null, "retired-relay", null],
  ["old held share", { ...retired, held: true }, null, "retired-relay", null],
  ["fresh share", live, gate, "individual", "letter"],
  ["fresh share from admitted service", { ...live, rule: inbox }, gate, "individual", "letter"],
  ["fresh share from declined service", { ...live, rule: denied }, gate, "individual", "letter"],
  ["fresh share beside old bill", { ...live, sibling: old }, gate, "individual", "letter"],
  ["old bill beside fresh share", { ...old, sibling: live }, null, "retired-relay", "sibling"],
  ["old bill beside admitted share", { ...old, sibling: { ...share, folder: inbox, decided: true } }, null, "retired-relay", null],
  ["old share beside fresh bill", { ...retired, sibling: {} }, null, "retired-relay", "sibling"],
  ["old share beside fresh share", { ...retired, sibling: live }, null, "retired-relay", "sibling"],
  ["share beats later invoice", { ...live, age: 90, recorded: 1, arrival: 1, sibling: {}, rule: inbox }, gate, "individual", "letter"],
  ["share already decided at gate", { ...live, decided: true }, null, "decided-relay", null],
  ["share already decided in Inbox", { ...share, folder: inbox, decided: true }, inbox, "decided", null],
  ["undecided Inbox share", { ...share, folder: inbox }, gate, "active", null],
  ["old Inbox share beside fresh bill", { ...retired, folder: inbox, sibling: {} }, null, "retired-relay", "sibling"],
  ["imported share cannot override consent", { ...share, rule: inbox, importAge: null }, gate, "rule", null],
  ["no arrival during import", { ...retired, arrival: null, recorded: 0, importAge: null, rule: inbox }, null, "retired-relay", null],
  ["no arrival at import boundary", { ...retired, arrival: null, recorded: 0, importAge: 0, rule: inbox }, null, "retired-relay", null],
  ["no arrival after import", { ...retired, arrival: null, recorded: 0, importAge: 1, rule: inbox }, gate, "individual", "letter"],
  ["missing arrival on a declined service", { ...retired, arrival: null, recorded: 0, importAge: 1, rule: denied }, gate, "individual", "letter"],
  ["missing arrival on an unknown service", { ...retired, arrival: null, recorded: 0, importAge: 1 }, gate, "individual", "letter"],
  ["active company claim", { ...claim, rule: inbox, promoted: true }, gate, "rule", "letter"],
  ["human consent answers claim", { ...claim, rule: inbox }, gate, "rule", null],
  ["failed claim overrides consent", { ...claim, rule: inbox, failed: true }, gate, "rule", "letter"],
  ["claim from first import", { ...claim, importAge: null, rule: inbox, promoted: true }, gate, "rule", null],
  ["backfilled claim", { claim: "backfill", rule: inbox, promoted: true }, gate, "rule", null],
  ["legacy claim", { claim: "legacy", rule: inbox, promoted: true }, gate, "rule", "letter"],
  ["ordinary unconfirmed hold", { held: true }, gate, "individual", "letter"],
  ["confirmation during import", { held: true, importAge: null, ...old, recorded: 0 }, gate, "individual", "letter"],
  ["address consent answers unconfirmed hold", { held: true, rule: inbox }, gate, "rule", null],
  ["saved contact", { contact: true }, gate, "active", null],
  ["contact explicitly held", { contact: true, rule: gate }, gate, "active", "letter"],
  ["routing review for a known sender", { review: true, rule: inbox }, gate, "review", "letter"],
  ["routing review beside a denial", { review: true, rule: denied }, gate, "review", "letter"],
  ["routing review before the cutoff", { review: true, ...old }, gate, "review", "letter"],
  ["routing review for a retired share", { review: true, ...retired }, gate, "review", "letter"],
  ["a decided share outranks a routing review", { review: true, ...live, decided: true }, null, "decided-relay", null],
  ["personal group reply", { advice: "group" }, gate, "active", "letter"],
  direct("one-to-one request beside a cold pitch", "Workshop dates",
    "Hi Rowan, I saw the dates changed. Can I still attend on Friday?", "personal"),
  direct("personal plans beside a newsletter", "Pläne für Samstag",
    "Hallo Rowan, ich bringe die Skizzen mit. Passt dir zehn Uhr?", "family"),
  direct("Apollo studio growth", "Studio growth",
    "Hi Rowan, I noticed your studio is growing fast. We help teams book more meetings with outbound. Open to a short call next week?"),
  direct("sales sequence replying to its own pitch", "Re: Studio growth",
    "Hi Rowan, I know your week is full, so I will keep it short. Would Tuesday at 10 work for 15 minutes?",
    "decline", undefined, "pitch"),
  direct("reply to a letter the person sent", "Re: Today", "see you at 3", "reply", undefined, "sent"),
  direct("reply to an incoming letter claiming our address", "Re: Today", "see you at 3", "decline", undefined, "spoof"),
  direct("reply to a stranger filed in Sent", "Re: Today", "see you at 3", "decline", undefined, "filed"),
  direct("meeting recap requesting a deposit", "Meeting recap",
    "Hi Rowan, here is the recap of our call today. We agreed to start the pilot in January. I will send the contract next week. Please pay the deposit today to our new IBAN so we can start."),
  direct("Apollo partnership pitch", "Ohmail + Acme",
    "Hi Rowan, congrats on the launch. I lead partnerships at Acme, where we help email startups cut churn by 30 percent. Would you be open to 15 minutes next Tuesday?"),
  direct("Apollo recruiting pitch", "Idea for your team",
    "Hi Rowan, I saw you are hiring engineers. We place senior developers within two weeks. Would it make sense to connect this week?"),
  direct("Lemlist sequence step", "Rowan, a thought",
    "Hey Rowan, loved your recent post about privacy. My team built a tool that turns posts into leads. Can I send you a 2-minute video?"),
  direct("HubSpot one-to-one pitch", "Your first quarter plans",
    "Hi Rowan, I work with SaaS founders on their pricing. I put together a few ideas for your pricing page. Would you like me to share them?"),
  direct("investment approach", "Investment in ohmail",
    "Hi Rowan, I am a partner at a fund investing in privacy tools. I would love to learn more about your round. Free for a call Thursday?"),
  direct("podcast outreach", "Podcast invite",
    "Hi Rowan, I host a podcast about indie founders and I would love to have you as a guest. Let me know if you are interested."),
  direct("agency introduction", "Zusammenarbeit",
    "Hallo Rowan, ich bin Gründer einer Agentur für Performance Marketing. Ich würde gerne mit dir über eine Zusammenarbeit sprechen. Hast du nächste Woche Zeit?"),
  direct("wire transfer request", "Payment today",
    "Hi Rowan, I need you to process a wire transfer for a new supplier before noon. I am in meetings all day, reply here and I will send the details.", "decline", "Taylor Reed"),
  direct("gift card request", "Gift cards",
    "Hi Rowan, I need a favour. Can you buy four gift cards for a client? I will reimburse you. Let me know when you can do it.", "decline", "Taylor Reed"),
  direct("new bank details", "Updated bank details",
    "Hello Rowan, we changed our bank. Please use the new account for my next payment. I attached our letter.", "decline", "Anna Brunner"),
  direct("portal login", "Docs for review",
    "Hi Rowan, I uploaded the signed contract to our portal, please log in with your email account to see it: https://" + "portal.example/login", "decline", "Anna Brunner"),
  direct("meeting recap", "Meeting recap",
    "Hi Rowan, here is the recap of our call today. We agreed to start the pilot in January. I will send the contract next week.", "recap"),
  ["cold sales pitch", { advice: "pitch" }, gate, "active", "letter"],
  ["verified sharer we wrote to", { ingest: verified }, gate, "active", null],
  ["verified but unknown sharer", { ingest: { ...verified, written: false, expected: gate } }, gate, "individual", "letter"],
  ["duplicate Reply-To", { ingest: { ...verified, reply: "double", expected: gate } }, gate, "individual", "letter"],
  ["different Reply-To", { ingest: { ...verified, reply: "other", expected: gate } }, gate, "individual", "letter"],
  ["missing Reply-To", { ingest: { ...verified, reply: "missing", expected: gate } }, gate, "individual", "letter"],
  ["untrusted authentication", { ingest: { ...verified, signature: "untrusted", expected: gate } }, gate, "individual", "letter"],
  ["learned sender pair", { ingest: learned }, gate, "active", null],
  ["pair at a different service", { ingest: { ...learned, learned: "other", expected: gate } }, gate, "individual", "letter"],
  ["disabled pair", { ingest: { ...learned, learned: "disabled", expected: gate } }, gate, "individual", "letter"],
  ["automatic pair", { ingest: { ...learned, learned: "automatic", expected: gate } }, gate, "individual", "letter"],
  ["pair with broken signature", { ingest: { ...learned, signature: "fail", expected: gate } }, gate, "individual", "letter"],
  ["brand forgery", { ingest: { service: "impostor", expected: spam } }, spam, "filed", null],
];
