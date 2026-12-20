# The portable organizer profile

How a mailbox carries its own ohmail configuration, and the exact format it is
written in. This page is the specification; the implementation and the same
text as a module comment live in
[`packages/core/src/adapters/organizer-profile.ts`](../packages/core/src/adapters/organizer-profile.ts).

ohmail keeps two kinds of record in the unsubscribed `ohmail/_meta` folder of
the mailbox it organizes. The organizer lease answers *who* organizes this
mailbox; the profile document answers *how this mailbox wants to be
organized*. Both live in the mailbox because the mailbox is the only medium
every deployment shares: a desktop install, the hosted service and a
self-hosted server can never query each other's databases, but they all read
the same folder. Connect the same mailbox from any of them and the
configuration is waiting — no export step, no transfer flow, no account
linkage.

On Proton Mail Bridge the settings folder is `Folders/ohmail/_meta`.
Each device finds it in the server's folder list before reading the profile.
The Screener and the other piles use the same parent. Rules still name
destinations such as `ohmail/Screener` so they work across devices.

The format is deliberately public. The point of storing configuration in your
own mailbox is that it stays **yours**: move between ohmail deployments and it
travels; stop using ohmail entirely and it is still there, in the mailbox, as
JSON anything can parse.

## The message

One RFC822 message in `ohmail/_meta`:

- Header `X-Ohmail-Profile: 1` — the discriminator. A message without it is
  not a profile and is invisible to the profile reader (the organizer lease's
  claim messages live in the same folder and carry `X-Ohmail-Lease: 1`
  instead; each reader ignores the other's records).
- Header `X-Ohmail-Install-Id` — which organizer wrote this copy. Transport
  bookkeeping, not configuration: it lets an organizer recognise its own
  previous write. It is a header rather than a JSON field so the document
  itself stays free of anything install-specific.
- Header `X-Ohmail-Profile-Version` — the document's `v`, repeated where a
  header read can see it, so a later format is recognised without reading the
  body. A writer of any version above 2 MUST write it; its absence means 1 or 2.
- Header `Date` — the document's `updatedAt`, cut to the second.
- Header `Subject: ohmail settings for this mailbox`, exactly.
- A plain-text body: a short human preamble (for whoever finds the message in
  an ordinary mail client), then the JSON document. A reader takes the
  substring from the body's first `{` to its last `}` — the preamble is
  guaranteed not to contain `{`. Every string value except the format fields
  (`updatedAt`, `producer`, rule and notification kinds, a rule's provenance
  and decision date, the away reply's audience, rate, dates and piles, the
  screening window's baseline and scope, a removed rule's kind, date and
  install) is written as JSON
  `\uXXXX` escapes; any JSON parser reads the same values. The body is 7-bit ASCII
  (`Content-Transfer-Encoding: 7bit`). Where a server stored the body re-encoded
  and says so in one `Content-Transfer-Encoding: quoted-printable` or `base64`
  header, a reader undoes that encoding before it takes the document.

## The JSON document, version 2

```jsonc
{
  "v": 2,                          // format version. REQUIRED. See versioning below.
  "updatedAt": "<ISO 8601>",       // when this copy was written, by the writer's clock
  "producer": {                    // which kind of organizer wrote it — provenance, not identity
    "kind": "local" | "cloud" | …, // an open set; readers must tolerate unknown kinds
    "version": "<build label>",
    "stamped": true                // optional: this copy's rules carry who decided them
  },
  "screening": {                   // optional: the organizer's screening window
    "baselineAt": "<ISO 8601 or null>",
    "dormancyDays": 60,
    "scope": "window" | "all_time"
  },
  "removedRules": [                // optional: rules a person removed, newest first
    {
      "kind": "sender" | "domain" | "header",
      "match": "<address | domain | header spec>",
      "subjectContains": "<optional>",
      "bodyContains": "<optional>",
      "removedAt": "<ISO 8601>",
      "by": "<install id>"
    }
  ],
  "preferences": {                 // optional: what you stated once for every install of this mailbox
    "subject": { "value": "head" | "each", "at": "<ISO 8601>" }
  },
  "screener": [                    // senders this mailbox has SCREENED IN (admitted)
    { "address": "<sender email, lowercased>", "name": "<display name, optional>", "source": "person" }
  ],
  "rules": [                       // where mail from matched senders is filed
    {
      "kind": "sender" | "domain" | "header",
      "match": "<address | domain | header spec>",
      "destination": "<canonical folder NAME, e.g. ohmail/News>",
      "priority": 0,
      "enabled": true,
      "provenance": "manual" | "migrated" | "promoted" | "seeded-from-sent",
      "subjectContains": "<optional narrowing term>",
      "bodyContains": "<optional narrowing term>",
      "personDecidedAt": "<optional ISO 8601 instant>"
    }
  ],
  "notifyRules": [                 // senders/threads opted back INTO notifications
    { "kind": "sender" | …, "target": "<spec>" }
  ],
  "awayResponder": {               // the single per-mailbox autoresponder, or null
    "enabled": false,
    "body": "<string or null>",
    "startsAt": "<ISO 8601 or null>",
    "endsAt": "<ISO 8601 or null>",
    "audience": "screened_in" | "everyone",
    "throttle": "always" | "per_message" | "per_day" | "per_week",
    "piles": ["INBOX" | "ohmail/Reads" | "ohmail/Receipts" | "ohmail/Screener", …]
  },
  "tagNames": ["<tag name>", …],   // the names of this mailbox's tags
  "signature": "<string or null>",     // the sign-off on mail sent from this address
  "signatureHtml": "<string>",         // optional — that sign-off's formatting, when it has any
  "impersonationFiling": false         // optional — present only while you turned off filing impersonations to Spam
}
```

## Field by field

The envelope:

| Field | Type | Meaning |
| --- | --- | --- |
| `v` | integer ≥ 1 | Format version. Required. This page documents version 2; ohmail reads version 1 as well, and always will. The number names the field set **and** the canonical ordering the document is written in — see versioning. |
| `folderRoot` | string, optional | `Folders/ohmail` when the server uses that root. The folder containing this profile determines where ohmail writes. |
| `updatedAt` | ISO 8601 string | When this copy was written, by the writer's clock. Readers coalesce duplicate messages by it — newest wins. |
| `producer` | object | Provenance, never identity: `kind` is an open set (`"local"`, `"cloud"`, a future value — readers must tolerate unknown kinds), `version` is the writer's build label. `stamped`, optional, is `true` when the copy's rules carry the date you decided them (`personDecidedAt`) wherever ohmail knows it. A copy written by an older ohmail has no `stamped`, so an import treats a promoted rule there that files a sender listed in that copy's `screener` into `INBOX`, `ohmail/News` or `ohmail/Receipts` as decided by you, unless this install already holds a rule for that sender or the rule is narrowed by a subject or body term. Only the value `true` counts. |
| `removedRules` | array, optional | The rules a person removed, each by its key (`kind`, `match`, and `subjectContains` and `bodyContains` when the rule had them), with `removedAt` (when it was removed) and `by` (the install that removed it, or that took the removal in with an Import). Newest first, at most 5,000, none older than a year at the copy's `updatedAt`; absent when there are none. An entry that cannot be read is skipped on its own, and so is one dated before 1970 or after the copy's `updatedAt`. It is what an Import reads to tell a rule the other install never had from one the person removed there (see "Removals travel"). It describes what happened, not the configuration, so it is not part of the payload you compare. |
| `preferences` | object, optional | What you stated once for every install of the mailbox. Each member is a word from a closed set with `at`, the instant you stated it. `subject` says where a conversation's subject stands in the reader: `"head"` (once, at the head of the conversation) or `"each"` (on each letter); nothing stated reads as `"head"`. An install that reads a copy takes a member into its own settings when the copy's `at` is later than the one it holds, and keeps that `at`; of two statements with one instant the word that sorts later holds. So the same copies read twice, or in another order, end in the same setting. A member that is absent is not stated, and a reader leaves what it holds alone: a copy written by an ohmail that does not know the key loses nothing, and the install that holds the statement writes it again, with its first instant, when it next organizes. Each member is read on its own: a member of another type, a word outside its set, an `at` in another form, an `at` before 1970, or one further ahead of the reader's clock than a few minutes, is not stated and never refuses the copy. Nothing else under this key is read. It is not part of the payload you compare, so a copy that differs only here asks no import question. |
| `screening` | object, optional | The screening window of the install that organizes the mailbox: `baselineAt` (when it finished screening its backlog, or `null` for a window measured from now), `dormancyDays` (a whole number from 1 to 365) and `scope` (`"window"`, or `"all_time"` to screen every sender). A device that only reads the mailbox applies this window to its Screener. Absent means the organizer did not state one; a reader then lists everyone in the Screener folder. A `baselineAt` in another form, before 1970, or further ahead of the reader's clock than a few minutes states no window either, and the reader lists everyone. It describes the organizer, not the configuration, so it is not part of the payload you compare. |

**`screener`** — an array of senders this mailbox has screened **in**:

| Field | Type | Meaning |
| --- | --- | --- |
| `address` | string | The sender's email address, lowercased. The natural key. |
| `name` | string, optional | The display name, when one was kept. Omitted rather than null. |
| `source` | `"person"`, optional | Present when a person screened the sender in. Absent means the sender was let in on inference (a reply to your mail, or acting on suggestions) or the document predates the field; a reader imports such an entry as inferred, which still lets ordinary mail through but never a name claiming a company the address does not belong to. A reader never upgrades a contact it already holds as inferred. The canonical form writes only `"person"`, so a document without the key keeps its fingerprint. |

**`rules`** — an array of filing rules, where mail from matched senders goes:

| Field | Type | Meaning |
| --- | --- | --- |
| `kind` | `"sender"` \| `"domain"` \| `"header"` | What `match` is matched against. |
| `match` | string | The address, the domain, or the header spec. |
| `destination` | string | The canonical folder **name** (`ohmail/News`, `ohmail/Screened`, …) — never an internal id. |
| `priority` | number | Higher wins between overlapping rules; `0` is the default. Read as a whole number from 0 to 1000; a value outside that range is read as the nearest end. |
| `enabled` | boolean | A disabled rule is kept, not deleted — re-enabling restores it exactly. |
| `provenance` | string | How the rule came to be. Today's writers emit `"manual"` (written by hand), `"migrated"` (imported from another tool), `"promoted"` (a screening decision — a screen-out and a spam verdict both leave one), or `"seeded-from-sent"` (the onboarding pass over your own Sent mail). The field is open: a reader must carry an unknown value through unchanged, never reject the profile over it. |
| `subjectContains` | string, optional | Narrows the rule to subjects containing this term. |
| `bodyContains` | string, optional | Narrows the rule to bodies containing this term. |
| `personDecidedAt` | string, optional | When ohmail marked this rule as decided by you, as an ISO 8601 instant; a Screener decision of yours, "Not junk, always allow" and a pause set it. Absent where nothing set it, which includes most rules you wrote by hand: their `provenance` already says they are yours. A reader keeps a date it already holds for that destination, and ohmail's learning never changes a rule that carries one. The date alone never unsubscribes you from a sender. |
| `byOhmail` | boolean, optional | Whether ohmail decided this rule. A person's decision date takes precedence for the chosen destination. When an older profile omits the mark, a Spam rule with neither a person's date nor recorded manual provenance requires evidence on each letter. Current copy keys include the mark. An offer saved by an older reader still works when that reader saw the same filing intent. |

**`notifyRules`** — an array of senders or threads opted back **into** notifications:

| Field | Type | Meaning |
| --- | --- | --- |
| `kind` | string | The target's kind; `"sender"` today, an open set. |
| `target` | string | The spec the kind interprets. |

**`awayResponder`** — the single per-mailbox autoresponder, or `null`:

| Field | Type | Meaning |
| --- | --- | --- |
| `enabled` | boolean | Whether it answers at all — a drafted-but-off responder travels too. |
| `body` | string or null | The reply's text. |
| `startsAt` | ISO 8601 or null | When it starts answering. |
| `endsAt` | ISO 8601 or null | When it stops. |
| `audience` | `"screened_in"` \| `"everyone"` | Who gets an answer. |
| `throttle` | `"always"` \| `"per_message"` \| `"per_day"` \| `"per_week"` | How often one person may be answered. `"per_message"` means once until the text changes. Absent in a document written by an older ohmail, which reads as `"per_day"`. |
| `piles` | array of `"INBOX"` \| `"ohmail/Reads"` \| `"ohmail/Receipts"` \| `"ohmail/Screener"` | Which piles the responder answers. `ohmail/News` is also accepted for the News pile; older scopes use `ohmail/Reads`. A SET: duplicates are collapsed and order carries no meaning. An empty array means it answers nobody. **Absent means unstated, not the default** — a document written by an older ohmail says nothing about scope, and a reader applying one leaves its own stored value alone rather than narrowing it. Members a reader does not recognise are dropped. |

The responder is reply-only: it answers in the correspondent's own thread under `Re: ` plus their
subject, so there is no subject to carry. A document written by an older ohmail may contain a
`subject` field; readers ignore it.

**`tagNames`** — an array of this mailbox's tag names, as plain strings.

**`signature`** — the text appended to mail sent from this address, or `null` for none. It is the
one field in this document that belongs to the MAILBOX rather than to the account: somebody with
two addresses has two signatures, so a document is written per mailbox and carries that mailbox's
own. Absent in a document written by an older ohmail, which reads as `null` — the same as an
explicit `null`, because there is no third state a signature can be in. The envelope's `v` does
not move for this: an older reader ignores the field and applies the rest correctly, and a newer
one supplies the default, so a document remains readable in both directions.

Whether an outgoing message actually carries it is the compose window's decision — the signature
is visible and removable there. This document records what the sign-off IS, not that it is used.

An import never loses a signature the mailbox already holds. A document with no signature leaves the
mailbox's own. A document whose signature differs from one the mailbox holds replaces it only when the
import card said so before the press ("your signature, replacing the one on this mailbox now") and the
press names that exact signature; otherwise the mailbox keeps its own and the confirmation says so. A
mailbox with no signature takes the document's. Text and markup are compared and written as one value.

What ohmail keeps of the settings and a signature for this: the organizer's record of a found document
names the copy by its fingerprint (a sha256 of its canonical settings, the signature among them),
followed by a digest of the removals it records when it records any (a sha256 of their keys, instants
and installs, cut to 32 hex digits), then by the second the copy was saved and a digest of the install
that wrote it (a sha256 of its install id, cut to 16 hex digits); the document's signature is named by a
receipt (a sha256 of text and markup together, cut to 32 hex digits); the answer to it (Import, Not now,
or saving this ohmail's settings over it) names the copy the same way; and a press handed to the
organizer keeps that name and the receipt of the signature its card said would be replaced. All are rows
of the account's audit trail, which are deleted after 365 days or with the account. Erasing the mailbox
takes these names (the fingerprint, the removals' digest, the second and the install's digest with them)
and the receipts off those rows when it is pressed, and again when the erasure finishes; an erasure an
earlier ohmail finished loses them on the server's next erasure pass. Removing a mailbox from a computer
takes them off that computer's store; a removal an earlier ohmail made on a computer or phone loses them
at its next start. The rows themselves stay. The status read of a press handed to the organizer carries
the copy's name in a request header, never in the address it asks.

**`signatureHtml`** — the same sign-off's formatting, when it has any. Optional, and ABSENT rather
than `null` when there is none: a document that never carried this key must keep the fingerprint it
was written with, so writers omit it and readers treat absent, `null` and blank markup as the one
answer, "this signature is plain text". It never appears without `signature` beside it — the plain
text is what a recipient reading in plain text gets, and markup alone would describe a message that
cannot be sent. The envelope's `v` does not move for this, on `signature`'s own argument.

**`impersonationFiling`** — `false`, present only while you have turned off ohmail filing a held
letter that impersonates a company to Spam on its own. Absent means unstated: filing is on by
default, and a reader importing a document without the key leaves its own setting alone, so a
document never turns the filing back on. Any value other than `false` reads as absent. An install
that starts organizing and finds another install's document saying `false` turns its own filing off
at once, without waiting for Import, and Not now leaves it off: the key can only turn filing off.
Written only while off, so a document that never carried the key keeps its fingerprint; the
envelope's `v` does not move for it, on `signature`'s argument.

## A complete example

One profile message exactly as ohmail writes it — regenerated from the writer
by the test suite, so it cannot drift from the code. Every address in it is
invented. Line endings on the wire are CRLF, as in any RFC822 message.

```text
X-Ohmail-Profile: 1
X-Ohmail-Install-Id: 0f4c7d1e-2b6a-4a51-9c3e-7d8f1a2b3c4d
X-Ohmail-Profile-Version: 2
Subject: ohmail settings for this mailbox
Date: Thu, 27 Aug 2026 09:30:00 GMT
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: 7bit

This message stores your ohmail settings for this mailbox: which senders
you have screened in, your filing rules, the rules you removed in the year
before this copy was written, notification choices, away reply and tag
names. Keeping them here means they live in YOUR mailbox: they travel with
it to any computer or service you connect it from, and they remain yours
even if you stop using ohmail.

Names and addresses below are written as JSON escapes; any JSON tool
shows them as text.

Deleting this message is safe. It only resets ohmail's settings for this
mailbox; your mail is not touched. ohmail writes a fresh copy when its
settings next change.

The format: versioned JSON, documented in ohmail's published source
(packages/core/src/adapters/organizer-profile.ts).

{
  "v": 2,
  "updatedAt": "2026-08-27T09:30:00.000Z",
  "producer": {
    "kind": "local",
    "version": "0.11.1",
    "stamped": true
  },
  "removedRules": [
    {
      "kind": "sender",
      "match": "\u006f\u0066\u0066\u0065\u0072\u0073\u0040\u006e\u0069\u006e\u0065\u0066\u006f\u006c\u0064\u002d\u0070\u0072\u0065\u0073\u0073\u002e\u0065\u0078\u0061\u006d\u0070\u006c\u0065",
      "removedAt": "2026-08-20T14:05:00.000Z",
      "by": "0f4c7d1e-2b6a-4a51-9c3e-7d8f1a2b3c4d"
    }
  ],
  "screener": [
    {
      "address": "\u0069\u006e\u0065\u0073\u002e\u0061\u0065\u0062\u0065\u0072\u0073\u006f\u006c\u0064\u0040\u0065\u0078\u0061\u006d\u0070\u006c\u0065\u002e\u006f\u0072\u0067",
      "name": "\u0049\u006e\u0065\u0073\u0020\u0041\u0065\u0062\u0065\u0072\u0073\u006f\u006c\u0064"
    },
    {
      "address": "\u006f\u0072\u0064\u0065\u0072\u0073\u0040\u006e\u0069\u006e\u0065\u0066\u006f\u006c\u0064\u002d\u0070\u0072\u0065\u0073\u0073\u002e\u0065\u0078\u0061\u006d\u0070\u006c\u0065"
    }
  ],
  "rules": [
    {
      "kind": "domain",
      "match": "\u0062\u0069\u006c\u006c\u0069\u006e\u0067\u002e\u0065\u0078\u0061\u006d\u0070\u006c\u0065",
      "destination": "\u006f\u0068\u006d\u0061\u0069\u006c\u002f\u0052\u0065\u0063\u0065\u0069\u0070\u0074\u0073",
      "priority": 0,
      "enabled": true,
      "provenance": "manual",
      "subjectContains": "\u0069\u006e\u0076\u006f\u0069\u0063\u0065"
    },
    {
      "kind": "sender",
      "match": "\u0064\u0065\u0061\u006c\u0073\u0040\u006c\u006f\u0075\u0064\u006d\u0061\u0069\u006c\u002e\u0065\u0078\u0061\u006d\u0070\u006c\u0065",
      "destination": "\u006f\u0068\u006d\u0061\u0069\u006c\u002f\u0051\u0075\u0061\u0072\u0061\u006e\u0074\u0069\u006e\u0065",
      "priority": 0,
      "enabled": true,
      "provenance": "promoted"
    },
    {
      "kind": "sender",
      "match": "\u006e\u0065\u0077\u0073\u006c\u0065\u0074\u0074\u0065\u0072\u0040\u006e\u0069\u006e\u0065\u0066\u006f\u006c\u0064\u002d\u0070\u0072\u0065\u0073\u0073\u002e\u0065\u0078\u0061\u006d\u0070\u006c\u0065",
      "destination": "\u006f\u0068\u006d\u0061\u0069\u006c\u002f\u0052\u0065\u0061\u0064\u0073",
      "priority": 0,
      "enabled": true,
      "provenance": "promoted"
    },
    {
      "kind": "sender",
      "match": "\u006e\u006f\u0072\u0065\u0070\u006c\u0079\u0040\u0072\u006f\u0075\u006e\u0064\u0061\u0062\u006f\u0075\u0074\u002e\u0065\u0078\u0061\u006d\u0070\u006c\u0065",
      "destination": "\u006f\u0068\u006d\u0061\u0069\u006c\u002f\u0053\u0063\u0072\u0065\u0065\u006e\u0065\u0064",
      "priority": 0,
      "enabled": false,
      "provenance": "manual"
    }
  ],
  "notifyRules": [
    {
      "kind": "sender",
      "target": "\u0069\u006e\u0065\u0073\u002e\u0061\u0065\u0062\u0065\u0072\u0073\u006f\u006c\u0064\u0040\u0065\u0078\u0061\u006d\u0070\u006c\u0065\u002e\u006f\u0072\u0067"
    }
  ],
  "awayResponder": {
    "enabled": false,
    "body": "\u0054\u0068\u0061\u006e\u006b\u0073\u0020\u0066\u006f\u0072\u0020\u0077\u0072\u0069\u0074\u0069\u006e\u0067\u0020\u2014\u0020\u0049\u0020\u0072\u0065\u0061\u0064\u0020\u006d\u0061\u0069\u006c\u0020\u0061\u0067\u0061\u0069\u006e\u0020\u006f\u006e\u0020\u0032\u0020\u0053\u0065\u0070\u0074\u0065\u006d\u0062\u0065\u0072\u002e",
    "startsAt": "2026-08-24T00:00:00.000Z",
    "endsAt": "2026-09-02T00:00:00.000Z",
    "audience": "screened_in",
    "throttle": "per_day",
    "piles": [
      "INBOX",
      "ohmail/Reads"
    ]
  },
  "tagNames": [
    "\u006b\u0069\u006c\u006e",
    "\u0070\u006f\u0074\u0074\u0065\u0072\u0079\u002d\u0066\u0061\u0069\u0072"
  ],
  "signature": "\u002d\u002d\u0020\u000a\u004a\u0075\u006e\u006f\u0020\u004d\u0061\u0072\u0063\u0068\u0065\u0074\u0074\u0069\u000a\u006b\u0069\u006c\u006e\u0020\u002b\u0020\u0077\u0068\u0065\u0065\u006c\u002c\u0020\u0042\u0061\u0073\u0065\u006c"
}
```

Things to notice: every list is sorted by its natural key (the payload is
canonicalized before writing, so identical configuration produces an
identical payload — compare the JSON below the envelope fields, or a
hash of it; the envelope's `updatedAt`, `producer` and `screening` and the message's own
`Date` header are write metadata with no stability guarantee in either
direction, so whole documents are not byte-comparable); the second rule is a spam verdict (a promoted rule to
`ohmail/Quarantine`), the last a screen-out (`ohmail/Screened`) that was later
disabled and kept; and the JSON sits after the human preamble, so the substring
from the body's first `{` to its last `}` is the document.

## Natural keys only — a rule, not a style

Every entry is keyed by what it *means* — a sender address, a folder name, a
tag name — never by an internal row id. A row id names a row in one
deployment's database; this document has to be readable by a deployment that
has never seen that database, and by software that is not ohmail at all.
Screened-**out** senders are not a separate section: a screen-out is recorded
as a rule whose destination is `ohmail/Screened`, because that is what the
decision durably is.

## Versioning: tolerant forward, honest about newer

- A reader **ignores unknown fields** at every level. A v1 reader handed a v1
  document that a later build decorated with extra fields reads the fields it
  knows and drops the rest — that is what lets an older desktop and a newer
  server read each other's documents.
- **`v` also names the canonical order.** ohmail identifies a document by a
  hash of its canonical form, and compares that hash across installs, so the
  ordering rule is part of the format rather than a detail of one writer.
  Version 1 sorts each array by its natural keys; entries agreeing on those
  keep the order they were written in. Version 2 sorts by the natural keys and
  then by the entry's own serialization, which orders every pair of entries
  that differ at all, and serializes object keys in code-unit order. Two
  installs holding the same configuration therefore write byte-identical v2
  documents whatever order their storage returned it in.
- **Version 1 is read for ever, exactly as it was written.** A v1 document is
  never re-ordered on being read — its identity is the one its writer gave it,
  so an install still recognises a document it wrote last year. It is rewritten
  as v2 the next time its settings change, and not before.
- **An older ohmail asks you to update.** A build that implements v1 only will
  read a v2 document as newer than it understands: it leaves the document
  alone, keeps its own settings, and says so. Updating that install clears it.
- A reader **refuses only** a document whose `v` is greater than the version
  it implements, and the refusal is a typed "newer" result, never an error:
  the caller says "written by a newer ohmail" and leaves the document alone.
  The writer enforces the leaving-alone too — an organizer that finds a newer
  document will not overwrite it, because it cannot represent fields it does
  not know and a rewrite would silently drop them.
- **Absence of the document means defaults.** A missing profile is a mailbox
  that has not stored one, never an error, and deleting the message only
  resets ohmail's settings for the mailbox — never your mail.

## Never secrets

No credential, token or key of any kind is ever part of this document — not
the mailbox password (the organizer holds it, the document does not), not API
keys, not encryption material. The serializers read only the configuration
named above, and the test suite pins the document's exact key census so a new
field is a reviewed decision, not a drive-by. The document also carries no
adaptive state (learning signals, graduations) — it is the human-made
configuration and nothing inferred.

## What does not travel

The document carries the human-made configuration and nothing inferred or
device-bound. Deliberately absent, so nobody discovers it at a switch:

- triage piles and Resurface timers — decisions about individual messages,
  with no IMAP representation yet;
- learned patterns and their graduation state — inferred, and re-learnable;
- notes, snippets and contact annotations;
- device pairings, sessions, billing — deployment-specific by nature;
- credentials of any kind (see above).

The mail itself needs no line here: it never left the mailbox.

## Update = append new + expunge old

IMAP has no in-place update. The new copy is appended first, read back, and
the copy it replaces expunged after, so a crash between the steps leaves two
documents rather than none; readers coalesce by `updatedAt` (newest wins).
A writer publishes every value the way a reader reads it back (an address
trimmed, a priority within 0 to 1000, an entry without its name left out), and
it never appends a copy that would not read back as written. A copy the server
stores so that it reads back otherwise is removed, and the same document is not
appended again until it changes or a day has passed. The organizer records in
its own store when a mailbox cannot keep its copy, and when it keeps one again,
so Settings names that mailbox wherever it is open.
Exactly one current profile message is the steady state. Settings another
install left in the folder (or a removed store under the same install id) stay
beside the organizer's own until the person imports them or saves this
install's settings over them, and an answered copy stays until the organizer's
copy carrying the answer is in the folder. So the folder holds at most the
organizer's current copy, the found copies it keeps (at most eight), the
answered copies whose answer is not published yet, and one older copy of the
organizer's own that a server would not let it remove yet: while such an older
copy is still there, the next write removes it instead of appending.

Settings messages are found by reading every message's headers in
`ohmail/_meta`, checked against the folder's message count — never by a header
SEARCH, which some servers answer with nothing. The organizer removes
superseded copies: its own at once (while the current document is another
install's, only once it has read that one), a found copy once the person
imported it or saved this install's settings over it, and a copy it does not
keep once the current document is ten minutes newer: another install's while
that install holds no fresh claim, and one under its own install id that is not
its own, as its own only once it has read the current document. It reads the
copies that are not its own by body, newest first and at most 64 a pass, a pass
every 30 seconds until it has read them all, and until then no copy goes by
age. It never
removes the current document, a found copy it keeps ("Not now" included), a
claim, or a message that is not an ohmail settings message.

Only the active organizer writes — the organizer lease already serializes
writers, so last-incumbent-wins and no merge algorithm exists.

An install that only reads the mailbox keeps a copy of the current document,
read again every few minutes, and shows the mail where the organizer's rules
place it. It applies none of them itself: nothing is moved or screened by a
reading install.

## A found document stays — and holds the screening

An organizer that takes over a mailbox and finds a foreign document it cannot
call its own does two things with the one question the document poses, and
refuses to answer it itself:

- **The found document stays.** It is surfaced for the user's import decision
  and is never overwritten or removed while that decision is open; the
  organizer writes its own settings beside it. An applied import, or saving
  this install's settings to the mailbox from Settings, answers the question,
  and the organizer then removes the found document. "Not now" answers the
  question for screening, leaves the found document in the mailbox and moves
  the question to the next found copy, when there is one. An answer covers
  that one copy: a copy saved later is a new question whenever it differs
  from the settings here, even when it says what an answered copy said, while
  the same copy read again after a restart is not. An answer given before
  copies were named this way covers the copies saved before it.
- **The consent gate holds, for the senders the document lets
  through.** While the decision is open, mail from a sender the found
  document screened in (or admits by a rule) keeps the folder the mailbox
  already has it in, instead of being re-screened by a store that has not yet
  imported the decisions travelling with the mailbox. The mailbox is the
  master: its standing placement was made under the previous organizer and is
  not undone by the act of switching; so is mail already where the document's
  own rule files it, such as a screened-out sender's mail in Screened out. A
  new letter from a sender the document does not know, or from one a document
  rule screens out, is screened as usual — no answer would let that mail
  through — and importing the document files the mail ohmail held in the
  Screener for the senders it screens out. A rule in the incoming store still applies, a message
  that fails authentication is still held, and a document written by a newer
  ohmail holds every "unknown sender" verdict until it is dismissed. Ordinary
  screening resumes once the import question is answered: before the next sync
  pass for the document the answer names, and within the organizer's next
  profile pass when the document changed under an open question. Mail kept in
  place while the question was open is not re-filed afterwards.

A document is the organizer's own only when it carries the organizer's install
id, was written no earlier than the organizer's record of the mailbox, and is a
copy the organizer's store recorded writing. The store records each copy's
write second before it appends the copy, and appends nothing while the database
refuses that record: no copy of its own is ever in the mailbox unrecorded. A
store restored from a backup (a desktop's data folder, a phone's database, a
server's database) has no record of the copies it wrote after the backup, so a
copy under its id that it has no record of is found settings: kept, held and
asked about, never rolled back to the restored settings, whatever the store
decides before or after it first reads the folder. The store's settings and the
times it changed them never decide whose a copy is. The store records each of
its copies again every 30 days while the copy is in the mailbox (its current
copy, and any other the folder still lists), so the audit log's one-year age-out
never takes the record of a copy still in the mailbox. It reads all its records,
not only the newest, so a pile of its own copies that a mailbox would not let it
remove stays its own, a year on too. It renews only a record it holds: a copy it
has no record of stays found settings.

The one exception is a copy written by a build that records nothing: one from a
release before 0.30.21, the first that records (0.30.20 does not), after a
rollback to it or a downgrade. It is the store's own wherever it lies in the
folder, once the organizer has read it by body: replaced by the store's later
settings and tidied without a question; so is a copy a restored store's later
life wrote while it ran such a build, which nothing tells from a rollback's.
Each copy names the release that wrote it in
`producer.version`: a build that records writes the release with the build's own
label after a `+` (a server, `0.30.21+<commit>`), a release from 0.30.21 on (an
app, a server built from source), or `0.0.0` (an engine run unbundled); a server
image before 0.30.21 wrote its commit alone. A copy under the store's id that
names a recording build and that the store has no record of was written by a
later life of the store. A copy under the store's id that is not its own is
found settings: one the organizer keeps is never removed on account of its age,
only once the person has answered it; one beyond the eight it keeps follows the
ten-minute rule once it has read every found copy, as another install's does.

A restored store that was asking about another install's settings asks about
those first; its later copy stays in the mailbox meanwhile. Once those are
answered, "Not now" included, the later copy is the question: the organizer
writes nothing beside it until the person answers it too, and the other
install's settings stay in the mailbox until the person imports or replaces
them. An Import that makes the store say exactly what the other install's
settings say answers them the same way.

Wherever the organizer meets a copy under its id that is not its own (at its
first read, beside settings just answered, at a write, or reading the folder
with nothing to write), that copy is the question in the same way: held and
asked about, never surfaced for the next write to replace. Only an Import or
"Save this ohmail's settings" on it lets the organizer replace it. Another
install's newer settings are asked about before it, and it stays in the
mailbox meanwhile.

An install id outlives the store that wrote under it: a phone keeps it when a
mailbox is removed and connected again, a desktop keeps it when a mailbox is
removed and added again, and a server uses one for every account it
organizes. Settings left under the same id before that record existed are
found settings like any other install's: kept, held for the person's answer,
and never replaced by the new store's own settings. Until the person answers,
the organizer writes nothing beside a copy under its own id that is not its own
while that copy is the newest it keeps, not even settings made in the meantime:
it stays the mailbox's newest settings,
so the next store under that id, or another install that takes over, finds it
and asks about it too. A hand-back before the answer says this install's own
settings stayed on it. "Not now" is an answer: from then on the organizer
publishes its own settings beside that copy, as it does beside another
install's, and the copy stays in the mailbox to import until the person imports
or replaces it.

## Every found copy is kept and asked about

A mailbox can hold several found copies: a phone that said "Not now", or never
answered, publishes its own settings beside the copy it found, and the next
install finds both. Every copy that is not the organizer's own when it takes
the mailbox over is found settings, whoever wrote it and however old it is, and
so is every copy it asks about later. The organizer keeps them, at most eight,
newest first, and asks about one at a time: the newest it has no answer for,
then, after Import, "Save this ohmail's settings" or "Not now", the next. A
copy answered "Not now" stays in the mailbox; once every found copy has an
answer, Settings offers the newest one answered "Not now", and the next once
that one is imported or replaced. The question survives a restart, and a store
that is removed leaves every found copy in the mailbox for the next install to
ask about. A found copy that says exactly what the store says asks nothing, and
the store's own copy replaces it; so does another install's copy that says only
its Screener window and records no removed rule (an organizer that has decided
nothing yet), since an Import of it would change nothing. A copy that names no
rule but records a removal still asks: the person removed every rule there. An older copy that lands beside an organizer
already organizing is an overlap's loser, not a question, and a found copy
older than the eight newest, whoever wrote it, follows the ten-minute rule once
the organizer has read every found copy; until then none goes by age, so a copy
behind many others is still found and asked about.

An organizer whose store says nothing yet still writes its Screener window
beside another install's found settings once it has a consent, because readers
apply the newest copy's window; beside an unanswered copy under its own id it
writes nothing until the person answers. An answer reaches the mailbox
within two profile passes, whatever the flush interval: the pass that reads the
answer releases the question, and the next one writes the store as the answer
left it. The copy the answer released stays in the mailbox until a copy of the
store read after the answer lands, or the mailbox's newest copy already says
what the store says; it leaves on the pass after that. So what was imported is
never in the store alone: when the mailbox refuses the append (a full mailbox,
a copy the server does not keep as written, a refused write record) or the
write waits for the person's answer about a copy under this install's id that
is not its own, the answered copy stays, with no time limit, until the next
write the mailbox accepts. A restart before then does not ask about it again.
When an import makes the store say exactly what the found
document says and a copy of this install's is newer beside it, that copy is
replaced, so readers read the imported settings.

## Removals travel

An Import adds the copy's settings and keeps every rule this install has that
the copy does not name, unless the copy records that a person removed that rule
on the install that wrote it. A rule this install has goes in an Import only
when all of these hold:

- the copy names no rule under its key and its `removedRules` lists the key;
  the newest entry
  per key is read, and only one dated no later than the copy and no more than
  the clock-skew bound ahead of this install's clock;
- that removal, less twice the clock-skew bound, is later than the rule's own
  last change and its creation, than a create pressed for that key, than the
  newest copy this install wrote of the mailbox well before the imported one,
  and than this install's newest earlier Import into the mailbox. A removal
  from before this install last published or took in the rule says nothing
  about it now;
- the Import's other guards hold: this copy (its rules and its removals) was
  not answered before with "Not now" or "Save this ohmail's settings", it skipped no rule and is under the
  rules bound, its instant parses, no other mailbox of the account is organized
  here, every other mailbox read here has a copy and none names the key, and no
  rule request under the key was applied within the last day unless the copy
  says it applied it.

Each rule removed this way is one change, moves no mail and files nothing
again. The copy's removals whose rule is gone here afterwards are kept here
with their own date and install, so this install's next copy carries them on.
Only a person's removal of one rule is recorded: on the rules page, an edit
that moves a rule to another key, or a removal pressed on a reader and applied
by the organizer. Removing many rules at once (starting the Screener over,
undoing an import from another mail service) and the rules ohmail retires by
itself are not recorded, so an Import never removes them elsewhere; nor is a
rule whose key (kind, match and terms) runs past 2,048 bytes. A rule made again
under a removed rule's key, whatever makes it (an edit that moves another rule
there included), ends that removal here, so it does not travel when that rule
goes again unrecorded; starting the Screener over drops every removal this
install recorded.

Copies written by an older ohmail record no removal, so an Import of one
removes nothing and an empty one asks nothing; a rule removed on an older
ohmail, or before an upgrade, does not travel. An older ohmail that reads a
copy from this one ignores `removedRules` and may write its own copy once
without them. A copy carries the removals of the year before it was written,
and is written again only when the settings change, so a removed rule's key
stays in the mailbox until ohmail next saves the settings more than a year
after the removal; with no change after that, it stays for as long as that
copy does. The copy names senders whose rules you removed as well as the ones
you have. This install keeps its own record of a removal until it records
another one more than a year later, a rule is made again under its key, the
Screener is started over, or the account is erased.

## What a reader in another mail client sees

`ohmail/_meta` is unsubscribed; some mail apps, Apple Mail among them, still
list and search it. Someone who browses into it finds a short message that
explains itself and is safe to delete. It never touches the Inbox and triggers no notifications. A note on
exposure: your mail provider already sees every sender as messages; this
document adds no information the mailbox does not already hold, except the
keys of the rules you removed in the year before the copy was written (see
"Removals travel" for how long a copy stays). Its size grows with the number
of senders you have screened in.
