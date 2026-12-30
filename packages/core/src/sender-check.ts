import { isRelayShare, mostlyShareLink, notification } from "./document-share.js";
import { DESTINATIONS, isConsentingDestination, type Destination } from "./types.js";
import { BRANDS, UMBRELLA_DOMAINS, type Brand } from "./brands.js";
import { campaignMail, salesPitchText, transactionalText } from "./campaign-mail.js";
import { foldForMatch, INVISIBLE, SOFT_HYPHEN } from "./text-fold.js";
import { isSharedProviderDomain } from "./rule-order.js";
import { GENERIC_NAME_TOKENS } from "./sender-name.js";
import type { ScreenerLearningContext } from "./classifier-port.js";
import type { ScreenerTopic, SenderReasonCode, ScreenerHoldDetail } from "@ohmail/wire";
import { declineNeedsReview, rationaleHoldsAtGate, type ClassifierHeaderFacts } from "./classify-prompt.js";

/**
 * WHO IS THIS MAIL REALLY FROM — a deterministic check that runs BEFORE the model and bounds what
 * its answer may say. The screening prompt names "a forged or deceptive sender, phishing" while
 * every field of the request was written by the sender, so the model was asked to spot forgery
 * with the evidence withheld: two first-time senders at unrelated domains, one "your domain
 * expires in 2 days" subject, both suggested `ohmail/Reads` at 0.95. This computes the facts
 * nobody outside can write — the sending domain against the brand the mail claims, the same
 * subject from strangers, the authentication verdict — hands them to the model as facts, and caps
 * the answer where they decide. Pure: no clock, no store, no network, no node builtin.
 */

/** The mailing's content supports filing only this letter. */
export const CAMPAIGN_APPEAL_REASON = "campaign_appeal";
/** A confident Spam verdict corroborated by this letter's dictionary claim. Never a sender rule. */
export const MODEL_IMPERSONATION_REASON = "model_impersonation";

/** Stored separately from the displayed reason so automatic action can refuse advisory decisions. */
export const BILLING_ADVISORY_REASON = "billing_advisory";
/**
 * The sender check's own hold of the model's Spam answer ({@link guardScreenerSuggestion}): stored
 * apart from the billing and brand holds so a later read knows the answer behind it was Spam. It is
 * as advisory as {@link BILLING_ADVISORY_REASON}: every check that refuses that reason refuses this.
 * Rows stored before it carry {@link BILLING_ADVISORY_REASON}.
 */
export const SPAM_HOLD_REASON = "spam_hold";
/**
 * The stored reasons no automatic action may act on (`@trafficflow/db` holds the same list): advice
 * without evidence of its own never files a letter. {@link impersonationFiling} is no exception. It
 * acts on what the letter is and reads no advice, so a held suggestion does not stop it either.
 */
export const ADVISORY_HOLD_REASONS: readonly string[] = [BILLING_ADVISORY_REASON, SPAM_HOLD_REASON, "share_link"];
export function isAdvisoryHoldReason(reason: string | null | undefined): boolean {
  return reason != null && ADVISORY_HOLD_REASONS.includes(reason);
}
export const BILLING_ADVISORY_CONFIDENCE = 0.7;

/**
 * MAY A DENY STORED UNDER THIS REASON STAND AS A RULE ON THE ADDRESS (`routing_decisions.sender_reason`,
 * mail 0156) — the act on suggestions asks before it writes one. Only a fact about the sender's own
 * letter may: none fired, its forged identity, a brand it names. The crowd (`campaign`) is other
 * senders' mail with the same subject, `auth_fail` says the letter is not the address's, and a
 * correspondent's advice never denies. NULL (stored before the column) and an unknown word may not.
 */
export function denyMayRuleTheAddress(reason: string | null | undefined): boolean {
  const r = reason as SenderReasonCode | "none";
  switch (r) {
    case "none": case "impersonation": case "brand_mismatch": return true;
    case "campaign": case "auth_fail": case "correspondent": case "conversation": case "share_link": case "personal_letter": return false;
    default: {
      const exhaustive: never = r;
      void exhaustive;
      return false;
    }
  }
}

/** Current stored passes and older DKIM-specific results use one alignment vocabulary here. */
export type SenderAuthVerdict =
  | "aligned" | "signed_unaligned" | "unsigned" | "fail" | "temperror" | "unavailable";

export interface ScreeningEvidence {
  /** The receiving mailbox, independent of the letter's recipient headers. */
  mailboxAddress: string;
  writtenToDomain: boolean;
  ownDomain?: boolean;
  protectedAddress?: boolean;
  protection?: ScreenerHoldDetail;
  writtenTo?: boolean;
  excluded?: ScreenerHoldDetail;
  providerSpam: boolean;
  headers: ClassifierHeaderFacts;
  /** One for this mailbox alone in To, otherwise the visible group size including it in To or Cc. */
  directRecipientCount?: number;
  bulkSender?: boolean;
  previouslyRead?: boolean;
  threadPeer?: boolean;
  acceptedThread?: boolean;
  citesMessage?: boolean;
  /** Only the person's own Sent copies establish a reply for a one-to-one suggestion. */
  ownThreadPeer?: boolean;
  citesOwnMessage?: boolean;
  citesOwnDomain?: boolean;
  replyToMismatch?: boolean;
  senderHistory?: boolean;
  listPost?: boolean;
  calendar?: boolean;
  domainInOhbox?: boolean;
  /** A read letter from another address at the sender's custom domain (never a shared mail provider's). */
  readFromDomain?: boolean;
  campaignText?: string;
}

/** One held sender's representative message, as much of it as this check reads. */
export interface SenderCheckInput {
  /** The envelope author's address. Lower-cased or not; this file folds case. */
  fromAddress: string;
  /** The display name the sender chose, when one was parsed. */
  fromName?: string | null;
  subject: string;
  snippet: string;
  /** `messages.auth_verdict`. NULL/absent ⇒ permissive — see the column's own docblock. */
  authVerdict?: string | null;
  screening?: ScreeningEvidence;
  /**
   * THIS letter replies into a conversation the person accepted into the Ohbox AS THE GATE'S THREAD ARM
   * WOULD ADMIT IT (`correspondent.ts#heldLettersReplyingIntoAccepted`): the provider's aligned pass, an
   * accepted letter of that conversation cited, and the sender named by an accepted letter somebody else
   * wrote. A fact the caller reads from the mailbox per letter; thread membership alone is none.
   */
  acceptedConversation?: { via: "wrote" | "screened_in" | "kept" } | null;
  /**
   * The conversation the letter is filed in (its stored thread), display data only: letters of one
   * conversation count once towards a campaign, never as many strangers, and never exempt from one.
   */
  conversation?: string | null;
}

/** What the check found. Every field is a FACT about this message, never a decision. */
export interface SenderSignals {
  /** The sender's registrable domain — empty when the address has none to read. */
  senderDomain: string;
  /**
   * The identity fact ({@link claimedIdentity}): the sender's name, or its local part, or the
   * subject's lead-in claims a dictionary brand and the address is not the brand's. Set from the
   * fact and from nothing else, so the gate and this cap can never disagree about one message.
   */
  impersonation?: { brand: string; brandDomains: readonly string[] };
  /** A dictionary claim from a foreign domain accompanied by an urgent billing or account subject. */
  urgentBrandImpersonation?: true;
  /** A billing identity mismatch without a dictionary entry, with or without a spoofing signal. */
  billingImpersonation?: "spoofing" | "unverified";
  /**
   * A brand named elsewhere — mid-subject, or in the preview beside urgency — by an address that
   * is not the brand's. Advice only: it bounds an admitting suggestion like `brandMismatch` does.
   */
  brandMention?: { brand: string; brandDomains: readonly string[] };
  /** A brand-shaped claim OUTSIDE the dictionary. A fact for the prompt; never a cap alone. */
  brandMismatch?: { claimed: string };
  /** How many DIFFERENT first-time sender domains carried this same subject in one pass. */
  campaign?: { count: number };
  /** The urgency lexicon fired. A weight for the model, never a cap alone. */
  urgency: boolean;
  /** The authentication verdict, when the column carries one. */
  auth?: SenderAuthVerdict;
  /** Where authenticated custom-domain mail can go if the model corroborates the category. */
  ownDomainDestination?: "INBOX" | "ohmail/News" | "ohmail/Receipts";
  writtenToDomain?: true;
  ownDomain?: true;
  protectedAddress?: true;
  protection?: ScreenerHoldDetail;
  writtenTo?: true;
  excluded?: ScreenerHoldDetail;
  confirmedShare?: true;
  serviceNotice?: true;
  campaignMail?: "appeal" | "engaged" | "receipt" | "service";
  /**
   * Sent as the sender's own mailing (an unsubscribe header or a bulk precedence, no mailing-list
   * marker) by a sender whose other mail this mailbox never read (nor mail from their custom domain)
   * and whose domain it never wrote to, and not a receipt or service notice by its subject and
   * preview. Can support a Spam answer, subject to the account's filing preference.
   */
  unsolicitedMailing?: true;
  /**
   * The letter's words make a sales pitch ({@link salesPitchText}: the writer offers their own
   * service to businesses and proposes a sales step aimed at the reader's own business), from a
   * sender as unknown as for {@link unsolicitedMailing}. Sent one to one or through a mailing tool
   * alike. Like {@link unsolicitedMailing}, it never makes a Spam answer on its own.
   */
  salesPitch?: true;
  bulkMailing?: true;
  strangerReply?: true;
  personalLetter?: true;
  /** A named, unmarked direct letter eligible for a personal or family topic. */
  soleRecipient?: true;
  newCompanyDomain?: true;
  protectedSender?: true;
  /** The protection rests on something checked about the sender, not only on how this letter reads. */
  familiarSender?: true;
  /** A service relayed a share, or a new sender sent little besides a document link. */
  shareLink?: true;
  /** A claimed reply, follow-up or promotion unsupported by any earlier exchange. */
  coldOutreach?: true;
  providerSpam?: true;
  /**
   * This account WROTE to the sender, or their mail answers a message it sent — a fact the
   * caller reads from the mailbox (`correspondent.ts`), never from anything the sender wrote.
   * {@link capSuggestion} refuses a denying answer over it; only a failed authentication, which
   * says this message is not from them, outranks it.
   */
  correspondent?: { sentAt: string };
  /**
   * The letter replies into a conversation the person accepted ({@link SenderCheckInput.acceptedConversation}).
   * Corroborated, {@link capSuggestion} refuses a denying answer over it as over a correspondent.
   */
  conversation?: { via: "wrote" | "screened_in" | "kept" };
  /**
 * Set ⇒ {@link capSuggestion} will bound the answer, and this is the sentence the row renders.
 * Only these four values ever leave this module towards a surface or a model — with the brand
 * (ours) and the count (ours) beside them. Nothing the sender wrote travels as a "fact".
 */
  reasonCode?: SenderReasonCode;
}

/**
 * PUBLIC SUFFIXES WITH A LABEL UNDER THEM — enough of the list to read a mail domain, not a
 * browser's. A registrable domain is what "the sender's address is not Metanet's" compares, so
 * `mail.metanet.ch` and `metanet.ch` must be one thing and `x.co.uk` and `y.co.uk` two. The full
 * Public Suffix List is a megabyte and a network fetch; this covers the two-label suffixes mail
 * actually arrives under, and an unlisted one degrades to the last two labels — which merges two
 * strangers at worst, the conservative direction for every signal here.
 */
const TWO_LABEL_SUFFIXES = new Set([
  "co.uk", "org.uk", "me.uk", "ac.uk", "gov.uk", "net.uk", "sch.uk",
  "co.jp", "or.jp", "ne.jp", "ac.jp", "go.jp",
  "com.au", "net.au", "org.au", "edu.au", "gov.au",
  "co.nz", "net.nz", "org.nz",
  "com.br", "com.mx", "com.ar", "com.tr", "com.cn", "com.hk", "com.sg", "com.my",
  "co.za", "co.in", "co.il", "co.kr", "co.at",
  "com.pl", "com.ua", "com.es", "gov.in", "nic.in",
]);

/**
 * The registrable domain ("eTLD+1") of a host, lower-cased; `""` when there is nothing to read.
 * `packages/services/src/auth/origins.ts` has a twin for WebAuthn rpIDs — that one answers a
 * question about BROWSER origins and refuses a bare public suffix; this one answers a question
 * about mail senders and never throws. Neither package may import the other's module here.
 */
export function registrableDomain(host: string): string {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (!h || h.includes("@") || h.includes(" ")) return "";
  const labels = h.split(".").filter(Boolean);
  if (labels.length < 2) return "";
  const lastTwo = labels.slice(-2).join(".");
  if (labels.length >= 3 && TWO_LABEL_SUFFIXES.has(lastTwo)) return labels.slice(-3).join(".");
  return lastTwo;
}

/** The registrable domain of an email address. `""` for anything without a readable one. */
export function senderDomainOf(address: string): string {
  const at = address.lastIndexOf("@");
  return at < 0 ? "" : registrableDomain(address.slice(at + 1));
}

/** Keep trust within the exact mail domain and exclude providers that share addresses. */
export function customMailDomain(address: string): string {
  const at = address.lastIndexOf("@");
  if (at <= 0) return "";
  const domain = address.slice(at + 1).trim().toLowerCase().replace(/\.$/, "");
  const registered = registrableDomain(domain);
  return registered && !isSharedProviderDomain(domain) && !isSharedProviderDomain(registered) ? domain : "";
}

/** The mail hosts that read an address's dots as nothing, under the one name they answer to. */
export const DOTLESS_HOSTS: ReadonlyMap<string, string> = new Map([["gmail.com", "gmail.com"], ["googlemail.com", "gmail.com"]]);

/**
 * WHO ELSE THIS SENDER IS: every address of one company, whose own mail domain names it, or one
 * mailbox at a shared provider in every spelling (a `+tag`, and dots where the host ignores them). Lower
 * case; what "Not spam" and a known company are remembered under.
 */
export function sameSenderKey(address: string): string {
  const a = address.trim().toLowerCase();
  if (customMailDomain(a) !== "") return senderDomainOf(a);
  const at = a.lastIndexOf("@");
  const host = a.slice(at + 1);
  const local = a.slice(0, Math.max(0, at)).replace(/\+.*$/u, "");
  const dotless = DOTLESS_HOSTS.get(host);
  return dotless === undefined ? `${local}@${host}` : `${local.replaceAll(".", "")}@${dotless}`;
}

/**
 * THE SUBJECT AS A CAMPAIGN KEY — lower-cased, digits folded to `#`, punctuation and whitespace
 * folded to single spaces. "Ihre Domain läuft in den nächsten 2 Tagen ab" and the same line with
 * a 3 are one campaign; the digits are the part a sender varies for free. Short keys are refused
 * (`""`): "hi" from two strangers is not a campaign, and folding would make it one.
 */
export function normalizeSubject(subject: string): string {
  const folded = subject
    .toLowerCase()
    .replace(/\d+/g, "#")
    .replace(/[^\p{L}\p{N}#]+/gu, " ")
    .trim();
  return folded.length >= 8 ? folded : "";
}

/**
 * THE URGENCY LEXICON, bilingual and deliberately small: the verbs a message uses to make someone
 * act before they think. A weight the model is told about and, with a brand claim it cannot
 * corroborate, the second half of a soft cap — never a cap on its own, because a real invoice
 * that really is overdue uses exactly these words.
 */
const URGENCY = [
  "expire", "expires", "expired", "expiring", "läuft ab", "laeuft ab", "abgelaufen", "ablauf",
  "overdue", "überfällig", "ueberfaellig", "mahnung", "letzte mahnung", "final notice",
  "renew", "renewal", "erneuern", "verlängern", "verlaengern",
  "suspend", "suspended", "gesperrt", "sperrung", "deaktiviert", "deactivated",
  "pay now", "zahlen sie", "jetzt zahlen", "bezahlen", "payment required", "zahlungsaufforderung",
  "verify your", "bestätigen sie", "bestaetigen sie", "action required", "handeln sie",
  "immediately", "sofort", "innerhalb von", "within 24", "last warning", "letzte warnung",
];

/** The service words a short gate needle must stand beside to claim a brand ("UBS Sicherheit"). */
const SERVICE_WORDS: ReadonlySet<string> = new Set([
  ...GENERIC_NAME_TOKENS,
  "paket", "sendung", "lieferung", "zustellung", "versand", "karte", "card", "bank", "zahlung",
  "payment", "login", "anmeldung", "abrechnungsteam", "zahlungsteam", "kontoservice",
]);

/**
 * What a carrier or a bank calls its service in the languages its forgeries come in. Read only beside a short brand
 * name in the display name, at a host that does not carry that name: elsewhere these are everybody's words.
 */
const SHORT_NAME_WORDS: ReadonlySet<string> = new Set([
  ...SERVICE_WORDS,
  "express", "parcel", "shipping", "shipment", "delivery", "tracking", "kurier", "pakete", "colis", "livraison", "expedition",
  "suivi", "facture", "paiement", "compte", "banque", "carte", "securite", "assistance", "pacco", "spedizione", "consegna",
  "fattura", "pagamento", "conto", "carta", "sicurezza", "banca", "assistenza", "servizio", "paquete", "envio", "entrega",
  "cuenta", "pago", "tarjeta", "seguridad", "servicio",
]);

/** Whether a subject has one of {@link SHORT_NAME_WORDS}: it speaks of a parcel, a bill or an account. */
const speaksOfService = (subject: string): boolean =>
  fold(subject.slice(0, MAX_IDENTITY_INPUT)).split(/[^\p{L}\p{N}]+/u).some((w) => SHORT_NAME_WORDS.has(w));

/** Everything this file compares is folded one way — `text-fold.ts#foldForMatch`. */
const fold = foldForMatch;

const isWordChar = (c: string): boolean => c !== "" && /[\p{L}\p{N}]/u.test(c);

/**
 * Every position at which `hay` names `needle` on word boundaries — from EACH hit, so
 * `PostFinanceCard | PostFinance` is read past its first, glued occurrence. `.` and `&` may sit
 * inside a needle; they are boundaries in the hay.
 */
function namedAt(hay: string, needle: string): number[] {
  const at: number[] = [];
  if (needle === "") return at;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
    if (!isWordChar(hay[i - 1] ?? "") && !isWordChar(hay[i + needle.length] ?? "")) at.push(i);
  }
  return at;
}

function names(hay: string, needle: string): boolean {
  return namedAt(hay, needle).length > 0;
}

/** Whether one of `said` is the word before or after a needle: a short one claims only beside such a word. */
function besideWordOf(said: ReadonlySet<string>, hay: string, i: number, needle: string): boolean {
  // Read within MAX_RUN on either side: the whole prefix made a crafted name of short needles quadratic.
  const from = Math.max(0, i - MAX_RUN);
  const pre = /([\p{L}\p{N}]+)[^\p{L}\p{N}]*$/u.exec(hay.slice(from, i));
  const cutBefore = pre !== null && pre.index === 0 && isWordChar(hay[from - 1] ?? "");
  const at = i + needle.length;
  const post = /^[^\p{L}\p{N}]*([\p{L}\p{N}]+)/u.exec(hay.slice(at, at + MAX_RUN));
  const cutAfter = post !== null && post[0].length === Math.min(MAX_RUN, hay.length - at) && isWordChar(hay[at + MAX_RUN] ?? "");
  const before = pre !== null && !cutBefore ? pre[1] : undefined;
  const after = post !== null && !cutAfter ? post[1] : undefined;
  return (before !== undefined && said.has(before)) || (after !== undefined && said.has(after));
}

/**
 * Letters and digits only, each kept with the span of the hay it came from, and the swaps a
 * sender makes for a letter folded back: `0 3 5` for `o e s`, `1 l i` as one letter. `Post-Finance`,
 * `P.o.s.t.F.i.n.a.n.c.e`, `P0stFinance`, `PostF1nance`, `PostFlnance` and `MyPostFinance` share
 * their skeleton with the needle they imitate. `rn` as `m` is a READING of the hay, never of a
 * brand: folded at a junction it swallows a brand's own letters (`YourNetflix`, `ElsterNachricht`).
 */
const SKELETON_SWAPS: Readonly<Record<string, string>> = { "0": "o", "1": "i", "l": "i", "3": "e", "5": "s" };
interface Skeleton { text: string; start: number[]; end: number[] }
function skeletonOf(s: string, foldRn: boolean): Skeleton {
  const kept: Array<{ c: string; start: number; end: number }> = [];
  let at = 0;
  for (const cp of s) {
    if (/[\p{L}\p{N}]/u.test(cp)) kept.push({ c: cp, start: at, end: at + cp.length });
    at += cp.length;
  }
  const out: Skeleton = { text: "", start: [], end: [] };
  const push = (c: string, start: number, end: number): void => {
    out.text += c;
    for (let k = 0; k < c.length; k++) { out.start.push(start); out.end.push(end); }
  };
  for (let k = 0; k < kept.length; k++) {
    const ch = kept[k]!;
    const next = kept[k + 1];
    if (foldRn && ch.c === "r" && next?.c === "n") { push("m", ch.start, next.end); k++; continue; }
    push(SKELETON_SWAPS[ch.c] ?? ch.c, ch.start, ch.end);
  }
  return out;
}
const letters = (s: string): number => (s.match(/\p{L}/gu) ?? []).length;

/** The two readings a name, a local part or a lead-in is matched in: `rn` folded (`Arnazon`) and not. */
const readingsOf = (s: string): Skeleton[] => [skeletonOf(s, true), skeletonOf(s, false)];

/** A gate needle this long is also matched by skeleton, anywhere in the hay. */
const SKELETON_MIN_LETTERS = 6;

interface GatedBrand {
  brand: Brand; gate: string[]; skeletons: string[]; gateShort: string[]; gateToken: string[];
  /** Per skeleton, the skeleton of the brand's own first word where its name joins two (PostFinance's "post"). */
  heads: Array<string | null>;
  /** Every gate and token needle with its separators removed, digits kept: what a run of whole tokens must BE. */
  fused: Set<string>;
  /** The short needles the same way ("1&1" is "11"): a run that is one claims beside a service word. */
  shortFused: Set<string>;
}

/** The rows that count for the fact, their needles folded once. A row without needles is advice. */
const GATED: readonly GatedBrand[] = BRANDS.flatMap((b) => {
  const gate = (b.gate ?? []).map(fold);
  const gateShort = (b.gateShort ?? []).map(fold);
  const gateToken = (b.gateToken ?? []).map(fold);
  if (gate.length === 0 && gateShort.length === 0 && gateToken.length === 0) return [];
  // The brand's skeleton keeps its `rn`: folded, `klarna` would read `kiama` in "Stucki Amanda".
  const long = gate.filter((n) => letters(n) >= SKELETON_MIN_LETTERS);
  const skeletons = long.map((n) => skeletonOf(n, false).text);
  // A one-word needle the brand's own name spells as two words ("PostFinance") keeps its first word;
  // a needle written with its space ("die post") never equals the joined words.
  const words = fold(splitCase(b.name)).split(" ").filter((w) => w !== "");
  const heads = long.map((n) => (words.length > 1 && words.join("") === n ? skeletonOf(words[0]!, false).text : null));
  const bare = (n: string) => n.replace(/[^\p{L}\p{N}]/gu, "");
  const fused = new Set([...gate, ...gateToken].map(bare));
  return [{ brand: b, gate, skeletons, heads, gateShort, gateToken, fused, shortFused: new Set(gateShort.map(bare)) }];
});

/**
 * THE LONGEST RUN WORTH READING: twice the longest needle a run can equal, so both `rn` readings fit.
 * Every reading is bounded by it: a token run stops growing past it, a short needle looks for its
 * service word within it, a lead-in is looked for within twice it. So a crafted name, local part or
 * subject costs time linear in its length, which {@link MAX_IDENTITY_INPUT} caps before any reading.
 */
const MAX_RUN = 2 * Math.max(...GATED.flatMap((g) => [...g.fused, ...g.shortFused, ...g.skeletons].map((n) => n.length)));

/** Letters and digits, every other run one space: the hay a token needle is read in. */
function tokenView(s: string): Skeleton {
  const out: Skeleton = { text: "", start: [], end: [] };
  let at = 0;
  let gap: [number, number] | null = null;
  for (const cp of s) {
    if (/[\p{L}\p{N}]/u.test(cp)) {
      if (gap !== null && out.text !== "") { out.text += " "; out.start.push(gap[0]); out.end.push(gap[1]); }
      gap = null;
      for (let k = 0; k < cp.length; k++) { out.start.push(at); out.end.push(at + cp.length); }
      out.text += cp;
    } else {
      gap = gap === null ? [at, at + cp.length] : [gap[0], at + cp.length];
    }
    at += cp.length;
  }
  return out;
}

/**
 * A TOKEN NEEDLE ("post ch") claims as its exact tokens or fused ("postch"), never inside a word
 * and never by skeleton: "Post Christian", "Post-Christmas" and "Postcheck" name nobody.
 */
function tokenNeedleSpans(view: Skeleton, needle: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const n of new Set([needle, needle.replace(/ /g, "")])) {
    for (let i = view.text.indexOf(n); i >= 0; i = view.text.indexOf(n, i + 1)) {
      const before = view.text[i - 1] ?? "";
      const after = view.text[i + n.length] ?? "";
      if ((before === "" || before === " ") && !/\p{L}/u.test(after)) spans.push([view.start[i]!, view.end[i + n.length - 1]!]);
    }
  }
  return spans;
}

/**
 * A skeleton match that crosses a gap between words begins and ends with whole words: "Post
 * Finance", "N.e.t.f.l.i.x" and "E L S T E R" do; "Daniel Sterner" and "Stucki Arnaud" do not.
 */
function wholeWordsAcross(hay: string, at: number, end: number): boolean {
  if (!/[^\p{L}\p{N}]/u.test(hay.slice(at, end))) return true;
  return !isWordChar(hay[at - 1] ?? "") && !isWordChar(hay[end] ?? "");
}

/**
 * "MyPost Finance", "IhrPost-Finance": a split match also stands where its first word ENDS with the
 * brand's own first word (`head`, either reading) and the match ends on a whole word — a word chosen
 * to lead into the brand. Read within {@link MAX_RUN}; a needle of two words ("die post") never takes it.
 */
function gluedHeadAcross(hay: string, at: number, end: number, head: string): boolean {
  if (isWordChar(hay[end] ?? "")) return false;
  let k = at;
  while (k < end && k - at <= MAX_RUN && isWordChar(hay[k] ?? "")) k++;
  if (k === at || k >= end || k - at > MAX_RUN) return false;
  return readingsOf(hay.slice(at, k)).some((r) => r.text === head);
}

/** Every span of the hay at which it claims the brand: a needle, its skeleton, a short needle by a service word. */
function claimSpans(hay: string, g: GatedBrand, readings: readonly Skeleton[], view: Skeleton): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const n of g.gate) for (const i of namedAt(hay, n)) spans.push([i, i + n.length]);
  for (const bare of readings) {
    for (const [k, n] of g.skeletons.entries()) {
      const head = g.heads[k] ?? null;
      for (let i = bare.text.indexOf(n); i >= 0; i = bare.text.indexOf(n, i + 1)) {
        const [at, end] = [bare.start[i]!, bare.end[i + n.length - 1]!];
        if (!wholeWordsAcross(hay, at, end) && !(head !== null && gluedHeadAcross(hay, at, end, head))) continue;
        spans.push([at, end]);
      }
    }
  }
  for (const n of g.gateShort) {
    for (const i of namedAt(hay, n)) if (besideWordOf(SERVICE_WORDS, hay, i, n)) spans.push([i, i + n.length]);
  }
  for (const n of g.gateToken) spans.push(...tokenNeedleSpans(view, n));
  return spans;
}

/**
 * A LOCAL PART AND A LEAD-IN CLAIM WHOLE TOKENS ONLY: a run of their tokens must BE a needle, fused,
 * or its skeleton in either reading, and never merely contain one ("administrator" is not Strato,
 * "revolution" is not Revolut). A local part splits at `.` `_` `-` `+`, digits and every other
 * non-letter; a lead-in keeps a digit in its word (`P0stFinance`) and splits where its case does
 * (`MyPostFinance`, `PostFinanceCH`). A short needle claims beside a service word.
 */
type Spans = Map<string, Array<[number, number]>>;
interface TokenRuns { exact: Spans; read: Spans; short: Spans }
/** A run's skeleton text, for letters and digits only: the swaps, and `rn` as `m` when asked. */
function runSkeleton(s: string, foldRn: boolean): string {
  let out = "";
  for (let k = 0; k < s.length; k++) {
    if (foldRn && s[k] === "r" && s[k + 1] === "n") { out += "m"; k++; continue; }
    out += SKELETON_SWAPS[s[k]!] ?? s[k]!;
  }
  return out;
}
/** The most runs one input stores. A belt: a hostile input past it loses its claim reading, never mail. */
const MAX_RUNS = 4096;
function tokenRunsOf(hay: string, withDigits: boolean): TokenRuns {
  const tokens = [...hay.matchAll(withDigits ? /[\p{L}\p{N}]+/gu : /\p{L}+/gu)]
    .map((m) => ({ t: m[0], s: m.index ?? 0, e: (m.index ?? 0) + m[0].length }));
  const runs: TokenRuns = { exact: new Map(), read: new Map(), short: new Map() };
  const add = (m: Spans, key: string, span: [number, number]): void => {
    const list = m.get(key);
    if (list === undefined) m.set(key, [span]); else list.push(span);
  };
  // Shortest runs first, so a belt that stops has read every single word and every short run.
  const joined: Array<string | null> = tokens.map(() => "");
  let stored = 0;
  for (let k = 0; k < tokens.length && stored < MAX_RUNS; k++) {
    let grew = false;
    for (let i = 0; i + k < tokens.length && stored < MAX_RUNS; i++) {
      const prev = joined[i];
      if (prev === null || prev === undefined) continue;
      const run = prev + tokens[i + k]!.t;
      if (run.length > MAX_RUN) { joined[i] = null; continue; }
      joined[i] = run;
      grew = true;
      stored++;
      const span: [number, number] = [tokens[i]!.s, tokens[i + k]!.e];
      add(runs.exact, run, span);
      add(runs.read, runSkeleton(run, true), span);
      add(runs.read, runSkeleton(run, false), span);
      if ([tokens[i - 1]?.t, tokens[i + k + 1]?.t].some((w) => w !== undefined && SERVICE_WORDS.has(w))) add(runs.short, run, span);
    }
    if (!grew) break;
  }
  return runs;
}
function tokenRunSpans(runs: TokenRuns, g: GatedBrand): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const take = (list: Array<[number, number]> | undefined): void => { for (const x of list ?? []) spans.push(x); };
  for (const n of g.fused) take(runs.exact.get(n));
  for (const k of g.skeletons) take(runs.read.get(k));
  for (const n of g.shortFused) take(runs.short.get(n));
  return spans;
}

/** A lead-in's words split where its case does, before the fold: `MyPostFinance` reads `My Post Finance`. */
function splitCase(s: string): string {
  return s.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2");
}

/** A shared provider owns nothing: anyone can register an address there, whichever row lists it. */
function owns(b: Brand, domain: string): boolean {
  return domain !== "" && b.domains.includes(domain) && !isSharedProviderDomain(domain);
}

/**
 * The dictionary brand whose own registrable domain this address is at (`mail.paypal.com` is
 * PayPal's), or `undefined`. A fact about the address only: whether a message really came from
 * there is its provider's verdict, which every caller reads beside this. Pure.
 */
export function ownedBrand(fromAddress: string): Brand | undefined {
  const domain = senderDomainOf(fromAddress);
  return BRANDS.find((b) => owns(b, domain));
}

/**
 * A REGISTRABLE DOMAIN AND THE OTHERS ITS COMPANY SENDS ITS OWN MAIL FROM: every domain of each brand
 * that owns it (Infomaniak's servers sit under `infomaniak.com` and `infomaniak.ch` alike), or the
 * domain alone where no brand owns it. Empty for `""`. Pure.
 */
export function companyDomainsOf(domain: string): ReadonlySet<string> {
  const out = new Set<string>(domain === "" ? [] : [domain]);
  for (const b of BRANDS) if (owns(b, domain)) for (const d of b.domains) out.add(d);
  return out;
}

/**
 * WHO AN ADDRESS AT A BRAND'S OWN DOMAIN SAYS IT IS FROM, as the "did not confirm" line names it: the
 * brand, where its registrable domain is that one brand's; the domain itself where it names no ONE
 * brand — a government's umbrella (`UMBRELLA_DOMAINS`: every federal office sends from under
 * `admin.ch`) or a domain two rows list. Naming the first row there put ESTV on a BAG letter.
 * `undefined` exactly where {@link ownedBrand} is, so the act's refusal and the line read one fact.
 */
export function ownedSenderName(fromAddress: string): string | undefined {
  const domain = senderDomainOf(fromAddress);
  const owners = BRANDS.filter((b) => owns(b, domain));
  if (owners.length === 0) return undefined;
  return owners.length === 1 && !UMBRELLA_DOMAINS.has(domain) ? owners[0]!.name : domain;
}

/** The most of a name, a local part or a subject the fact reads: each is cut here before any reading. */
const MAX_IDENTITY_INPUT = 4096;
/**
 * And AFTER the fold, which can multiply an input's length (NFKC writes `⒜` as `(a)`): a name is read
 * to 4,096 units, a local part to 256 — RFC 5321 allows 64 octets, so a valid one's expansion fits.
 */
const MAX_FOLDED_NAME = 4096;
const MAX_FOLDED_LOCAL_PART = 256;

/** A claimed identity the sender's address does not back. `via` is where the claim was read. */
export interface IdentityFact {
  brand: string;
  via: "name" | "local_part" | "subject_lead";
}

/** What the fact reads, and nothing else: no Reply-To, no snippet, no body. */
export interface IdentityInput {
  fromName: string | null;
  fromAddress: string;
  subject: string;
}

/**
 * The lead-in a service notification wears, for the FACT: `Brand: …`, `Brand - …` or `Brand | …` in
 * any case, read after NFKC with invisibles removed, past `Re:`/`AW:`/`WG:`/`Fwd:`, leading symbols
 * and an opening quote; or a bracketed tag, `[Brand] …`, which claims only when the brand is all it
 * says beside service words (`[owner/repo]` names a repository, not a sender). A digit after the
 * first letter is admitted so `P0stFinance:` reaches the skeleton. Only the capture is read.
 */
const LEAD_IN_FACT = /^([\p{L}][\p{L}\p{N}&.\- ]{2,30}?)\s*["'\u2019\u201C\u201D\u00BB]?\s*[:|\u2013\u2014-]\s+\S/u;
const ANSWER_PREFIX = /^(?:re|aw|antw|sv|odp|r[eé]p|risp|vs|回复|答复|返信)\s*[:：]/iu;
const REPLY_PREFIX = /^(?:re|aw|wg|fwd?)\s*:\s*/iu;
const FORWARD_PREFIX = /^(?:(?:re|aw)\s*:\s*)*(?:wg|fwd?)\s*:/iu;
const LEAD_SYMBOLS = /^[^\p{L}\p{N}[]+/u;
const BRACKET_TAG = /^\[([^\]]{2,40})\]/u;
function leadInOf(subject: string): { text: string; tag: boolean } | undefined {
  let s = subject.normalize("NFKC").replace(INVISIBLE, "").replace(SOFT_HYPHEN, "");
  for (let i = 0; i < 4; i++) {
    const next = s.replace(LEAD_SYMBOLS, "").replace(REPLY_PREFIX, "");
    if (next === s) break;
    s = next;
  }
  // A lead-in is at most 30 characters before its separator: look within twice MAX_RUN, never the
  // whole subject, whose runs of spaces made the lead-in's own pattern quadratic.
  const head = s.slice(0, 2 * MAX_RUN);
  const tag = BRACKET_TAG.exec(head)?.[1]?.trim();
  if (tag) return { text: tag, tag: true };
  const lead = LEAD_IN_FACT.exec(head)?.[1]?.trim();
  return lead ? { text: lead, tag: false } : undefined;
}

/** Outside `[start, end)` the hay says nothing but service words: `[PostFinance Sicherheit]`. */
function onlyServiceWordsOutside(hay: string, start: number, end: number): boolean {
  const rest = `${hay.slice(0, start)} ${hay.slice(end)}`.split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "");
  return rest.every((w) => SERVICE_WORDS.has(w));
}

/**
 * THE IDENTITY FACT — the one definition, read by the gate (`rules.ts`), stored on the row
 * (`messages.sender_check`) and capping every suggestion ({@link senderCheckAll}). The claim is
 * read from the display name, the address's local part and the subject's lead-in, each on its
 * own; it holds when the address owns a brand a source names and no brand the address does own
 * overlaps that match ("Migros Bank" at migrosbank.ch). A relay's own brand beside a user-chosen
 * name ("PostFinance (via Google Drive)") excuses nothing. First claim wins. Pure.
 */
export function claimedIdentity(input: IdentityInput): IdentityFact | undefined {
  const claim = readClaim(input);
  return claim === undefined ? undefined : { brand: claim.brand.name, via: claim.via };
}

/** The fact as read, with where it stands: the source's folded text and every span naming the brand. */
interface ClaimReading {
  brand: Brand;
  via: IdentityFact["via"];
  hay: string;
  spans: Array<[number, number]>;
  /** The folded display name, whichever source claimed. */
  name: string;
}

/** {@link claimedIdentity}'s reading, kept whole for {@link impersonationFiling}. */
function readClaim(input: IdentityInput): ClaimReading | undefined {
  // The ordinary fold reads Cyrillic н as h. In mixed-script brand names it can also
  // stand for n. Keep the ordinary reading first and try only one additional spelling.
  const claim = readClaimSpelling(input);
  if (claim) return claim;
  const name = input.fromName?.slice(0, MAX_IDENTITY_INPUT) ?? "";
  const subject = input.subject.slice(0, MAX_IDENTITY_INPUT);
  const mixed = /(\p{Script=Latin})[Нн](?=\p{Script=Latin})/u;
  if (!mixed.test(name) && !mixed.test(subject)) return undefined;
  return readClaimSpelling({ ...input, fromName: name.replace(mixed, "$1n"), subject: subject.replace(mixed, "$1n") });
}

function readClaimSpelling(input: IdentityInput): ClaimReading | undefined {
  const sources: Array<{ via: IdentityFact["via"]; hay: string; tag: boolean }> = [];
  const capped = (s: string): string => (s.length > MAX_IDENTITY_INPUT ? s.slice(0, MAX_IDENTITY_INPUT) : s);
  const name = input.fromName === null ? "" : fold(capped(input.fromName)).slice(0, MAX_FOLDED_NAME);
  if (/[\p{L}\p{N}]/u.test(name)) sources.push({ via: "name", hay: name, tag: false });
  const at = input.fromAddress.lastIndexOf("@");
  const local = fold(capped(at < 0 ? input.fromAddress : input.fromAddress.slice(0, at))).slice(0, MAX_FOLDED_LOCAL_PART);
  if (local !== "") sources.push({ via: "local_part", hay: local, tag: false });
  const subject = capped(input.subject);
  const lead = leadInOf(subject);
  if (lead !== undefined) sources.push({ via: "subject_lead", hay: fold(splitCase(lead.text)), tag: lead.tag });

  const domain = senderDomainOf(input.fromAddress);
  for (const { via, hay, tag } of sources) {
    const runs = via === "name" ? null : tokenRunsOf(hay, via === "subject_lead");
    const readings = runs === null ? readingsOf(hay) : [];
    const view = tokenView(hay);
    const hits = GATED.flatMap((g) => (runs !== null ? tokenRunSpans(runs, g) : claimSpans(hay, g, readings, view))
      .filter(([s, e]) => !tag || onlyServiceWordsOutside(hay, s, e))
      .map(([s, e]) => ({ brand: g.brand, s, e })));
    /* A short name with a carrier's or a bank's word beside it ("Dhl Express"), or alone over a subject that has one
       ("DHL": "Votre colis"). A name that is also a word needs both. At a host that carries the name (`dhl.fr`,
       `ing.es`) neither says anything: it may well be the brand's own. */
    if (via === "name") {
      const spoken = speaksOfService(subject);
      for (const g of GATED) for (const n of g.gateShort) {
        for (const s of namedAt(hay, n)) {
          const beside = besideWordOf(SHORT_NAME_WORDS, hay, s, n);
          if (!(g.brand.alsoAWord ? beside && spoken : beside || (spoken && hay.trim() === n))) continue;
          if (!carriesName(g.brand, input.fromAddress.slice(at + 1))) hits.push({ brand: g.brand, s, e: s + n.length });
        }
      }
    }
    // Acrobat is also an ordinary word. Only read it as the product on an Adobe-named domain.
    if (domain.includes("adobe") && hay.includes("acrobat")) {
      const adobe = BRANDS.find(b => b.name === "Adobe");
      if (adobe) for (const s of namedAt(hay, "acrobat")) hits.push({ brand: adobe, s, e: s + "acrobat".length });
    }
    const owned = hits.filter((h) => owns(h.brand, domain));
    const claim = hits.find((h) => !owns(h.brand, domain) && !owned.some((o) => o.s < h.e && h.s < o.e));
    if (claim) {
      const spans = hits.filter((h) => h.brand === claim.brand).map((h): [number, number] => [h.s, h.e]);
      return { brand: claim.brand, via, hay, spans, name };
    }
    if (via === "name" && owned.length === 0) {
      const billing = billingClaim(name, subject, domain);
      if (billing) return billing;
    }
  }
  return undefined;
}

/** A stored row as the passes hold it: the fact's inputs and the column the ingest wrote. */
export interface IdentityRow extends IdentityInput {
  senderCheck: string | null;
  senderCheckBrand: string | null;
}

/**
 * The fact for a stored row: the column when it was checked, the function when it never was —
 * so no window exists in which an unchecked row reads as "nothing found". A value outside the
 * closed set reads as unchecked.
 */
export function identityOfRow(row: IdentityRow): IdentityFact | null {
  if (row.senderCheck === "none") return null;
  const fresh = claimedIdentity(row) ?? null;
  if (row.senderCheck !== "impersonation") return fresh;
  return { brand: row.senderCheckBrand || fresh?.brand || "", via: fresh?.via ?? "name" };
}

/** Legal forms a company's own name carries beside it ("Hostpoint AG"): never a second name. */
const LEGAL_FORMS: ReadonlySet<string> = new Set([
  "ag", "gmbh", "sa", "sarl", "sàrl", "se", "inc", "ltd", "llc", "plc", "kg", "ug", "eg",
]);

/** The words of `hay` outside `spans`, one pass by code point; a span cutting a word splits it. */
function wordsOutside(hay: string, spans: ReadonlyArray<readonly [number, number]>): string[] {
  const merged: Array<[number, number]> = [];
  for (const [s, e] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last !== undefined && s <= last[1]) last[1] = Math.max(last[1], e); else merged.push([s, e]);
  }
  const words: string[] = [];
  let word = "";
  let k = 0;
  let at = 0;
  for (const cp of hay) {
    while (k < merged.length && merged[k]![1] <= at) k++;
    const covered = k < merged.length && merged[k]![0] <= at;
    if (!covered && isWordChar(cp)) word += cp;
    else if (word !== "") { words.push(word); word = ""; }
    at += cp.length;
  }
  if (word !== "") words.push(word);
  return words;
}

/** A dealer's words: a partner's shop wears the brand's name and is not the brand. */
const DEALER_WORDS: ReadonlySet<string> = new Set(["shop", "store"]);

/** Beside a brand, a word that adds no second name: a service word, a legal form, or digits. */
const besideOnly = (w: string): boolean => SERVICE_WORDS.has(w) || LEGAL_FORMS.has(w) || letters(w) === 0;

const BILLING_SUBJECT = [
  "account", "billing", "card", "invoice", "payment", "subscription",
  "abo", "abonnement", "abrechnung", "karte", "konto", "rechnung", "zahlung",
  "zahlungsart", "zahlungsmethode", "zahlungsdaten",
];
const BILLING_URGENCY = [...URGENCY, "final reminder", "letzte erinnerung", "urgent", "dringend"].map(fold);
const BILLING_ROLES = new Set([
  "abrechnung", "abrechnungsteam", "abrechnungsabteilung", "accounting", "accounts",
  "billing", "billingdepartment", "billingteam", "buchhaltung", "kundendienst", "kundenservice",
  "kundensupport", "security", "sicherheit", "support", "zahlungsteam",
]);
const DEPARTMENT_WORDS = new Set([
  "abteilung", "center", "centre", "department", "dept", "finance", "finanzen", "payable", "receivable", "zentrale",
]);

export function hasBillingPressure(subject: string): boolean {
  const folded = fold(subject.slice(0, MAX_IDENTITY_INPUT));
  if (FORWARD_PREFIX.test(folded)) return false;
  const words = folded.replace(/[^\p{L}\p{N}]+/gu, " ");
  return BILLING_SUBJECT.some((term) => names(words, term))
    && BILLING_URGENCY.some((term) => names(words, term));
}

/** An urgent subject can corroborate a display name presenting itself as a brand's own service. */
function billingClaim(name: string, subject: string, domain: string): ClaimReading | undefined {
  if (!domain || !hasBillingPressure(subject)) return undefined;

  for (const brand of BRANDS) {
    if (owns(brand, domain)) continue;
    const spans = [fold(brand.name), ...brand.aliases.map(fold)].flatMap((needle) =>
      namedAt(name, needle).map((start): [number, number] => [start, start + needle.length]),
    );
    if (spans.length === 0) continue;
    const outside = wordsOutside(name, spans);
    if (outside.every(besideOnly) && (brand.gateBilling || outside.some((word) => SERVICE_WORDS.has(word)))) {
      return { brand, via: "name", hay: name, spans, name };
    }
  }
  return undefined;
}

/** Folded, letters and digits only: `hosting-renewals.example` reads `hostingrenewalsexample`. */
function bareOf(s: string): string {
  let out = "";
  for (const cp of fold(s)) if (isWordChar(cp)) out += cp;
  return out;
}

const DICTIONARY_NAMES = new Set(BRANDS.flatMap((brand) => [brand.name, ...brand.aliases].map(bareOf)));
const THIRD_PARTY_NAME = /(?:^|[^\p{L}\p{N}])(?:via|for|fur|forwarded by|on behalf of|im auftrag von)(?:$|[^\p{L}\p{N}])/u;

/** Read a contraction as successive prefixes of the company's words, in order. */
function contractedName(label: string, words: readonly string[]): boolean {
  if (words.length < 2 || label.length > 63 || label.length < words.length * 2) return false;
  let offsets = new Set([0]);
  for (const word of words) {
    const next = new Set<number>();
    for (const offset of offsets) {
      for (let i = 0; i < word.length && label[offset + i] === word[i]; i++) {
        if (i >= 1) next.add(offset + i + 1);
      }
    }
    if (next.size === 0) return false;
    offsets = next;
  }
  return offsets.has(label.length);
}

function nameMatchesDomain(words: readonly string[], domain: string): boolean {
  const domainLabel = fold(domain.split(".")[0] ?? "");
  const label = bareOf(domainLabel);
  const initials = words.map((word) => word[0]).join("");
  return label.includes(words.join(""))
    || words.some((word) => word.length >= 5 && label.includes(word))
    || (words.length >= 2 && domainLabel.split("-").some((part) => part === initials || contractedName(part, words)));
}

function knownDomainLookalike(domain: string): boolean {
  const [label, ...suffix] = domain.split(".");
  if (!label || label.length < 5) return false;
  const skeleton = skeletonOf(fold(label), true).text;
  const ending = suffix.join(".");
  return BRANDS.some((brand) => brand.domains.some((owned) => {
    if (owned === domain) return false;
    const [ownLabel, ...ownSuffix] = owned.split(".");
    return ownLabel !== undefined && ownLabel.length >= 5 && ownSuffix.join(".") === ending
      && skeletonOf(fold(ownLabel), true).text === skeleton;
  }));
}

/** An unknown organisation's service claim. The role or subject alone is no identity claim. */
function unknownBillingClaim(input: SenderCheckInput, domain: string): boolean {
  if (!domain || !input.fromName || !hasBillingPressure(input.subject)) return false;
  const name = fold(input.fromName.slice(0, MAX_IDENTITY_INPUT)).slice(0, MAX_FOLDED_NAME);
  if (THIRD_PARTY_NAME.test(name)) return false;
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.some((word) => BILLING_ROLES.has(word))) return false;
  const claim = words.filter((word) => !besideOnly(word) && !BILLING_ROLES.has(word) && !DEPARTMENT_WORDS.has(word));
  const organization = claim.join("");
  return organization.length >= 5 && !DICTIONARY_NAMES.has(organization) && !nameMatchesDomain(claim, domain);
}

/** Missing telemetry cannot stand in for a failed or explicitly unaligned check. */
function lacksAlignment(raw: string | null | undefined): boolean {
  const verdict = raw?.trim();
  return verdict === "fail" || verdict === "signed_unaligned" || verdict === "unsigned" || verdict === "unauthenticated";
}

export function urgentBrandImpersonation(input: IdentityInput): boolean {
  return hasBillingPressure(input.subject) && senderDomainOf(input.fromAddress) !== "" && claimedIdentity(input) !== undefined;
}

/** Assess the letter itself before it can move with a sender-wide decision. */
export function billingFilingPolicy(input: IdentityInput & { legacyImpersonation?: boolean }): "urgent" | "advisory" | undefined {
  const domain = senderDomainOf(input.fromAddress);
  const known = claimedIdentity(input) !== undefined;
  if (known && domain && hasBillingPressure(input.subject)) return "urgent";
  if (known || input.legacyImpersonation || unknownBillingClaim({
    ...input, snippet: "",
  }, domain)) return "advisory";
  return undefined;
}

/** Every token the brand's own name is spelled with, separators removed: what its own domains carry. */
function brandTokens(b: Brand): string[] {
  const firstLabels = b.domains.filter((d) => !isSharedProviderDomain(d)).map((d) => d.split(".")[0] ?? "");
  return [b.name, ...b.aliases, ...(b.gate ?? []), ...(b.gateShort ?? []), ...(b.gateToken ?? []), ...firstLabels]
    .map(bareOf).filter((t) => t.length >= 2);
}

/** Why a held letter claiming a brand stays where the person decides it. */
export type ImpersonationKeep =
  | "own" | "consented" | "correspondent" | "kept_before" | "listed" | "put_back"
  | "no_claim" | "stale_claim" | "not_presented" | "brand_domain" | "sent_for_brand" | "conversation" | "code" | "name_only";

/** One held letter as the filing reads it: the stored fact and the fields it is read from again. */
export interface ImpersonationLetter extends IdentityInput {
  senderCheck: string | null;
  senderCheckBrand: string | null;
  /** `messages.sensitivity_category`: a code, a reset, a verification or a security alert. */
  sensitivityCategory: string | null;
  /** The letter's own `Reply-To` and `DKIM-Signature` lines, as written; empty where it has none. */
  replyTo: readonly string[];
  signatures: readonly string[];
  /** It passed through a list or a forwarder, by its own headers: its check can fail with nothing wrong. */
  passedOn: boolean;
  /** Its conversation holds a letter from another address that lies where the person keeps mail. */
  inKeptConversation: boolean;
  /** `messages.auth_verdict`: whether the letter passed the check of the domain it is written from. */
  authVerdict: string | null;
  /** A model asked about this very letter answered Spam, whether or not the answer was held for a person. */
  modelSaidSpam: boolean;
}

/** The sender's ties to the account, read by the caller; any one keeps the letter. */
export interface ImpersonationTies {
  /** One of the account's own addresses, or an address at its own domain. */
  own: boolean;
  /** Named by a rule of any kind and state, or a contact of any source. */
  consented: boolean;
  /** Written to by the account, or answering its mail. */
  correspondent: boolean;
  /**
   * The person knows the sender or their company ({@link sameSenderKey}): an earlier letter lies where
   * they keep mail, or another address of the company is a contact, let in, written to or kept.
   */
  keptBefore: boolean;
  /** A mailing list's address. */
  listed: boolean;
  /** The sender of a letter the person put back. */
  putBack: boolean;
}

export type ImpersonationVerdict = { file: true; brand: string } | { file: false; keep: ImpersonationKeep };

/** A host that carries one of the brand's names, its own domains' first labels included. */
function carriesName(b: Brand, host: string): boolean {
  const bare = bareOf(host);
  return bare !== "" && brandTokens(b).some((t) => bare.includes(t));
}

/** The host a relay or a forwarder wrote into the local part: `info_at_mailer_shop_com_x7k2`, `news=shop.com`. */
const EMBEDDED_HOST = /(?:^|[^a-z0-9])at[^a-z0-9](.+)$|=(.+)$/iu;

/**
 * Whether a service, a relay or a forwarder may be writing for the brand: the letter's Reply-To, a
 * signature on it, or the sender's address kept in the local part names the brand's own domain or one
 * that carries its name (a regional one). Anyone can write any of the three, so it proves nothing. It
 * only keeps the letter where the person decides.
 */
function namesBrandDomain(b: Brand, letter: ImpersonationLetter): boolean {
  const local = letter.fromAddress.slice(0, Math.max(0, letter.fromAddress.lastIndexOf("@"))).toLowerCase();
  const embedded = EMBEDDED_HOST.exec(local);
  const hosts = [
    ...letter.replyTo.flatMap((line) => [...line.matchAll(/@([a-z0-9.-]+)/giu)].map((m) => m[1] ?? "")),
    ...letter.signatures.map((line) => /(?:^|;)d=([^;]+)/iu.exec(line.replace(/\s+/gu, ""))?.[1] ?? ""),
    embedded?.[1] ?? embedded?.[2] ?? "",
  ];
  if (hosts.some((host) => owns(b, registrableDomain(host)) || carriesName(b, host))) return true;
  const labels = (s: string): string => `.${s.toLowerCase().replace(/[^a-z0-9]+/gu, ".")}.`;
  return b.domains.some((d) => !isSharedProviderDomain(d) && labels(local).includes(labels(d)));
}

/** What a mailing list or a forwarder leaves in a letter's headers. */
const PASSED_ON_HEADERS = ["list-id", "list-post", "resent-from", "resent-sender", "resent-to", "x-forwarded-for", "x-forwarded-to"];

/**
 * Whether a letter was passed on by a list or a forwarder: one of their headers, or an ARC line saying
 * that it passed its check at the first server it reached. Its sender can write all of them, so they only
 * take the failed check away as a sign and never add one.
 */
export function wasPassedOn(headers: Readonly<Record<string, readonly string[] | undefined>>): boolean {
  return PASSED_ON_HEADERS.some((name) => (headers[name]?.length ?? 0) > 0)
    || (headers["arc-authentication-results"] ?? []).some((line) => /^\s*i\s*=\s*1\s*;/iu.test(line) && /\bdmarc\s*=\s*pass\b/iu.test(line));
}

/**
 * DOES OHMAIL FILE THIS HELD LETTER TO SPAM ON ITS OWN. Nobody confirms it, so two independent signs
 * must agree.
 *
 * THE NAME: the letter presents itself as a dictionary brand and nothing else, from a host that is no
 * listed company's and carries none of the brand's names, with no sign of a service, a relay or a
 * forwarder writing for the brand, no code in it and no tie between its sender and the account. The
 * stored fact must still be the one the function reads today. A name that is not only the brand's
 * ({@link Brand.alsoAWord}), or a bare local part under no name, counts only over a subject about a
 * bill or an account. The name alone leaves the letter waiting with its warning: a real company's
 * letter from an address the dictionary does not know looks exactly like this.
 *
 * AND ONE MORE: a model asked about this letter answered Spam, or the letter failed the check of the
 * domain it is written from (not where a list or a forwarder passed it on), or its subject presses for a
 * bill or an account ({@link hasBillingPressure}). Without a model the other two decide. Where the name
 * already needed the bill, only the failed check says something new: the model learns of the claim from
 * ohmail's own line alone ({@link senderFacts}), and its instructions call a claimed brand over a bill
 * phishing, so its Spam would be the name and the bill said twice.
 *
 * Two earlier decisions stand. A company OUTSIDE the dictionary is never filed for its wording: it makes
 * no claim here. And advice without evidence of its own files nothing: here the letter's own claim is
 * the evidence, so a held Spam answer no longer stops the filing and is instead what completes it.
 *
 * The claim is a fact about this letter: the caller files it alone and writes nothing about the
 * address. Pure.
 */
export function impersonationFiling(input: { letter: ImpersonationLetter; ties: ImpersonationTies }): ImpersonationVerdict {
  const { letter, ties } = input;
  const keep = (k: ImpersonationKeep): ImpersonationVerdict => ({ file: false, keep: k });
  if (ties.own) return keep("own");
  if (ties.consented) return keep("consented");
  if (ties.correspondent) return keep("correspondent");
  if (ties.keptBefore) return keep("kept_before");
  if (ties.listed) return keep("listed");
  if (ties.putBack) return keep("put_back");
  if (letter.senderCheck !== "impersonation") return keep("no_claim");
  const claim = readClaim(letter);
  if (claim === undefined || !letter.senderCheckBrand || claim.brand.name !== letter.senderCheckBrand) return keep("stale_claim");
  // The name, or the local part under a name of service words only; a subject's lead-in never files. A
  // shop carries the brand's name as a dealer, and a bounce names the mail system it comes from.
  const beside = wordsOutside(claim.hay, claim.spans);
  const shortName = claim.via === "name" && (claim.brand.gateShort ?? []).some((n) => names(claim.hay, fold(n)));
  const presented = beside.every((w) => (besideOnly(w) || (shortName && SHORT_NAME_WORDS.has(w))) && !DEALER_WORDS.has(w))
    && !/^(?:postmaster|mailer-daemon)@/iu.test(letter.fromAddress)
    && (claim.via === "name" || (claim.via === "local_part" && wordsOutside(claim.name, []).every((w) => SERVICE_WORDS.has(w))));
  const bill = hasBillingPressure(letter.subject);
  // A bare local part under no name is a person's surname (`elster@`) or a shop's own box (`paypal@`).
  const bareLocal = claim.via === "local_part" && !beside.some((w) => SERVICE_WORDS.has(w));
  // A name that is also a word is the brand's once its own words stand beside it and in the subject ("UPS Express").
  const alsoAWord = claim.brand.alsoAWord === true &&
    !(shortName && beside.some((w) => SHORT_NAME_WORDS.has(w)) && speaksOfService(letter.subject));
  const weakName = alsoAWord || bareLocal;
  if (!presented || (weakName && !bill)) return keep("not_presented");
  /* The whole host: a mailing service often carries its customer's name in front of its own domain. An
     address with no readable domain cannot be said to be somebody else's, nor one among the brand's
     customers' servers, nor one at another listed company's: a merger, a group or a partner writes under
     both names. A shared provider's domain owns nothing here, though a brand's row lists it. */
  const host = letter.fromAddress.slice(letter.fromAddress.lastIndexOf("@") + 1);
  const domain = senderDomainOf(letter.fromAddress);
  if (domain === "" || carriesName(claim.brand, host) || claim.brand.customerHosts?.includes(domain) === true
    || ownedBrand(letter.fromAddress) !== undefined) return keep("brand_domain");
  if (namesBrandDomain(claim.brand, letter)) return keep("sent_for_brand");
  if (letter.inKeptConversation) return keep("conversation");
  if (letter.sensitivityCategory !== null) return keep("code");
  const failed = authOf(letter.authVerdict) === "fail" && !letter.passedOn;
  const second = failed || (!weakName && (letter.modelSaidSpam || bill));
  if (!second) return keep("name_only");
  return { file: true, brand: claim.brand.name };
}

/** Where a brand's name was found outside the fact. The subject claims; a snippet mentions. */
type Claim = "strong" | "mention";

/**
 * A BRAND NAMED OUTSIDE THE FACT'S SOURCES — anywhere in the name or the whole subject, or in the
 * preview's first 300 characters. Advice for the suggestion and the prompt, never a hold. First
 * match wins; the dictionary is ordered by sector and no message honestly claims two brands.
 */
function mentionedBrand(input: SenderCheckInput): { brand: Brand; claim: Claim } | undefined {
  const strong = fold(`${input.fromName ?? ""} ${input.subject}`);
  const mention = fold(input.snippet.slice(0, 300));
  let weak: Brand | undefined;
  for (const b of BRANDS) {
    const needles = [fold(b.name), ...b.aliases.map(fold)];
    if (needles.some((n) => names(strong, n))) return { brand: b, claim: "strong" };
    if (weak === undefined && needles.some((n) => names(mention, n))) weak = b;
  }
  return weak ? { brand: weak, claim: "mention" } : undefined;
}

/**
 * A BRAND-SHAPED CLAIM THE DICTIONARY DOES NOT HOLD — the `"<Name>: …"` / `"<Name> - …"` lead-in a
 * service notification wears. Bounded hard on purpose: a capitalized word in a subject is most of
 * all mail, so this reads only the LEAD-IN position, skips the generic service words, and skips
 * anything the sender's own domain already carries. It caps nothing by itself — it is a fact for
 * the prompt, and half of a soft cap.
 */
/** The `"<Name>: ..."` / `"<Name> - ..."` lead-in a service notification wears. */
const LEAD_IN = /^\s*([\p{Lu}][\p{L}&.\- ]{2,30}?)\s*[:\u2013\u2014-]\s+\S/u;

function claimedOrgToken(input: SenderCheckInput, domain: string): string | undefined {
  const bare = domain.replace(/[^a-z0-9]/g, "");
  // THE SUBJECT'S LEAD-IN AND NOTHING ELSE. A display name was read here too and it read every
  // PERSON as an organisation — "Anna Brunner" at a domain that is not "brunner" is most personal
  // mail there is, and a fact stated about all of it is noise in every prompt. A "<Name>: ..."
  // lead-in is a sender asserting WHO IS WRITING; a display name is just a name.
  const lead = LEAD_IN.exec(input.subject);
  const claim = lead?.[1]?.trim();
  if (!claim) return undefined;
  for (const raw of claim.split(/[^\p{L}\p{N}]+/u)) {
    const t = raw.toLowerCase();
    if (t.length < 4 || GENERIC_NAME_TOKENS.has(t)) continue;
    if (bare.includes(t.replace(/[^a-z0-9]/g, ""))) return undefined;
    return claim;
  }
  return undefined;
}

/** The authentication verdict, read as the column's own union. Anything else is absent. */
function authOf(raw: string | null | undefined): SenderAuthVerdict | undefined {
  const v = (raw ?? "").trim();
  if (v === "pass") return "aligned";
  return v === "aligned" || v === "signed_unaligned" || v === "unsigned"
    || v === "fail" || v === "temperror" || v === "unavailable"
    ? v
    : undefined;
}

function applyScreeningEvidence(
  input: SenderCheckInput, out: SenderSignals, relay: boolean, authenticatedBrand: boolean,
) {
  const { auth, senderDomain } = out;
  const evidence = input.screening;
  let eligibleNote = false;
  let directEvidence = false;
  if (evidence) {
    if (!relay && isAuthenticatedOwnDomain(input.fromAddress, evidence.mailboxAddress, input.authVerdict)) {
      out.ownDomainDestination = ownDomainCategory(input.subject, evidence);
    }
    if (auth === "aligned" && evidence.ownDomain) out.ownDomain = true;
    if (evidence.protectedAddress) out.protectedAddress = true;
    if (evidence.protection) out.protection = evidence.protection;
    if (evidence.writtenTo) out.writtenTo = true;
    if (evidence.excluded) out.excluded = evidence.excluded;
    if (evidence.calendar) out.protection ??= "meeting";
    if (evidence.acceptedThread) out.conversation = { via: "kept" };
    if (evidence.ownThreadPeer || evidence.citesOwnMessage) out.protection ??= "reply";
    if (auth !== "fail" && evidence.writtenToDomain) out.writtenToDomain = true;
    if (evidence.providerSpam) out.providerSpam = true;
    const campaign = campaignMail({
      fromAddress: input.fromAddress,
      subject: input.subject,
      text: evidence.campaignText || input.snippet,
      headers: evidence.headers,
    });
    if (campaign) out.campaignMail = campaign === "appeal" &&
      (evidence.previouslyRead || evidence.writtenToDomain) ? "engaged" : campaign;
    const h = evidence.headers;
    const bulk = h.listUnsubscribe || h.listId || h.bulk || h.listPrecedence;
    if (bulk) out.bulkMailing = true;
    const text = input.subject.slice(0, 512) + " " + (evidence.campaignText || input.snippet);
    const peer = evidence.threadPeer || evidence.citesMessage || evidence.citesOwnDomain;
    const exchange = peer || input.acceptedConversation || evidence.writtenToDomain;
    const title = input.subject.trimStart();
    const forward = FORWARD_PREFIX.test(title);
    const company = customMailDomain(input.fromAddress);
    if (!exchange && !forward && ANSWER_PREFIX.test(title)) out.strangerReply = true;
    if (company && evidence.domainInOhbox === false && !evidence.writtenToDomain) {
      out.newCompanyDomain = true;
    }
    // Reading an imported promotion is not an admission. A different sender at the same
    // business protects personal correspondence, not the business's bulk advertising.
    const opening = fold(text.slice(0, 1200));
    const cold = (bulk || !!company) && COLD_OUTREACH.test(opening);
    const pitch = salesPitchText(text);
    const transactional = transactionalText(text);
    const kept = evidence.senderHistory || evidence.domainInOhbox;
    if (authenticatedBrand || (auth === "aligned" && kept && transactionalText(title))) out.serviceNotice = true;
    const direct = evidence.directRecipientCount === 1;
    eligibleNote = !bulk && !pitch && !evidence.bulkSender && !evidence.listPost && !h.autoSubmitted &&
      !evidence.calendar && !forward && !transactional && !INVITATION.test(title) &&
      !MARKETING.test(opening) && !SEQUENCE.test(opening) && !LURE.test(opening) &&
      looksPersonal(input, evidence, ANSWER_PREFIX.test(title) || !!peer);
    if (direct && eligibleNote) {
      eligibleNote = !cold && !evidence.replyToMismatch && !DIRECT_LURE.test(opening) &&
        !lookalikeSender(senderDomain, evidence.mailboxAddress);
      // A reply prefix or a reference at our domain alone can be invented by a stranger.
      directEvidence = !!evidence.citesOwnMessage || (!!evidence.ownThreadPeer && ANSWER_PREFIX.test(title)) ||
        MEETING_RECORD.test(opening);
    }
    const personal = !bulk && ((!company && !pitch) || PERSONAL_NOTE.test(opening));
    const trustHistory = auth === "aligned" || (!evidence.ownDomain && !transactional);
    if (input.acceptedConversation || (trustHistory && (evidence.senderHistory || (!bulk && evidence.domainInOhbox))) ||
        (h.listId && evidence.previouslyRead && (evidence.listPost || !h.listUnsubscribe))) out.familiarSender = true;
    if (authenticatedBrand || out.conversation || out.familiarSender || forward || personal || evidence.calendar || INVITATION.test(title) || transactional) {
      out.protectedSender = true;
    } else if (!evidence.previouslyRead && !evidence.readFromDomain) {
      if (senderMailing(h)) out.unsolicitedMailing = true;
      if (pitch) out.salesPitch = true;
      if (out.strangerReply || cold) out.coldOutreach = true;
    }
  }

  return { eligibleNote, directEvidence };
}

/**
 * THE CHECK, over a whole pass at once — `campaign` is the only signal that cannot be computed
 * from one message, and computing it needs the set the pass is about to ask about. Returns one
 * `SenderSignals` per input, in order. Two senders at the SAME registrable domain are one sender
 * for this purpose: a campaign is strangers, not a mailing list sending twice.
 */
export function senderCheckAll(inputs: readonly SenderCheckInput[]): SenderSignals[] {
  const domainsBySubject = new Map<string, Set<string>>();
  const domains = inputs.map((i) => senderDomainOf(i.fromAddress));
  /* A REPLY THE GATE'S THREAD ARM WOULD ADMIT IS NO STRANGER: it neither counts towards a campaign nor
     is counted as one. Shared references alone are the senders' own words: they neither raise a
     campaign nor exempt from one, the conversation counting once. */
  const relays = inputs.map(i => isRelayShare(i.fromAddress, i.fromName, i.subject, i.snippet));
  const conversing = (i: SenderCheckInput, n: number): boolean => !relays[n] && i.acceptedConversation != null;
  inputs.forEach((i, n) => {
    if (conversing(i, n)) return;
    const key = normalizeSubject(i.subject);
    // One conversation is ONE voice however many write in it: it neither makes a campaign alone nor is
    // exempt from one, counted once beside the strangers writing on their own.
    const d = i.conversation ? `conversation:${i.conversation}` : domains[n] ?? "";
    if (!key || !d) return;
    const set = domainsBySubject.get(key) ?? new Set<string>();
    set.add(d);
    domainsBySubject.set(key, set);
  });

  return inputs.map((input, n) => {
    const senderDomain = domains[n] ?? "";
    const out: SenderSignals = { senderDomain, urgency: false };

    const auth = authOf(input.authVerdict);
    if (auth) out.auth = auth;

    // A forgery can copy a genuine notification's subject. The provider's authenticated
    // original must not become part of the campaign by sharing that subject.
    const authenticatedBrand = auth === "aligned" && ownedBrand(input.fromAddress) !== undefined;
    const evidence = input.screening;
    const { eligibleNote, directEvidence } = applyScreeningEvidence(input, out, !!relays[n], authenticatedBrand);

    // Prior mail from the relay says nothing about the next person using it.
    if (relays[n] || (!out.ownDomainDestination && !input.acceptedConversation &&
        !evidence?.senderHistory && mostlyShareLink(evidence?.campaignText || input.snippet))) {
      out.shareLink = true;
      if (relays[n] && auth === "aligned" && notification(input.fromAddress.trim().toLowerCase())) out.confirmedShare = true;
    }
    const text = fold(`${input.subject} ${input.snippet.slice(0, 300)}`);
    out.urgency = URGENCY.some((w) => text.includes(w));

    const key = normalizeSubject(input.subject);
    const count = key && !conversing(input, n) ? domainsBySubject.get(key)?.size ?? 0 : 0;
    if (count >= 2 && !authenticatedBrand) out.campaign = { count };
    if (!relays[n] && input.acceptedConversation) out.conversation = { via: input.acceptedConversation.via };

    // THE CLAIM AGAINST THE ADDRESS: the identity fact, and nothing else, decides `impersonation`.
    const fact = claimedIdentity({
      fromName: input.fromName ?? null, fromAddress: input.fromAddress, subject: input.subject,
    });
    const factBrand = fact ? BRANDS.find((b) => b.name === fact.brand) : undefined;
    if (factBrand) {
      out.impersonation = { brand: factBrand.name, brandDomains: factBrand.domains };
      if (senderDomain && hasBillingPressure(input.subject)) out.urgentBrandImpersonation = true;
    } else if (senderDomain) {
      if (unknownBillingClaim(input, senderDomain)) {
        out.billingImpersonation = lacksAlignment(input.authVerdict) || knownDomainLookalike(senderDomain)
          ? "spoofing" : "unverified";
      }
      // A snippet MENTION counts only with urgency beside it — see `mentionedBrand`.
      const named = mentionedBrand(input);
      if (named && !owns(named.brand, senderDomain) && (named.claim === "strong" || out.urgency)) {
        out.brandMention = { brand: named.brand.name, brandDomains: named.brand.domains };
      }
    }
    // A listed company writing from its confirmed address claims no other one: its prefix is a product or a topic.
    if (!out.impersonation && !out.brandMention && senderDomain && !authenticatedBrand) {
      const token = claimedOrgToken(input, senderDomain);
      if (token) out.brandMismatch = { claimed: token };
    }

    if (eligibleNote && senderDomain && !out.shareLink && !out.campaign && !out.campaignMail && !out.providerSpam &&
        !out.impersonation && !out.billingImpersonation && !out.brandMention && !out.urgency && auth !== "fail") {
      if (evidence?.directRecipientCount === 1) out.soleRecipient = true;
      if (!out.soleRecipient || directEvidence) out.personalLetter = true;
    }
    out.reasonCode = decideReason(out);
    return out;
  });
}

/** Both the recommendation and its automatic filing use the advised letter's mailbox. */
export function isAuthenticatedOwnDomain(
  fromAddress: string, mailboxAddress: string, authVerdict: string | null | undefined,
): boolean {
  const domain = customMailDomain(fromAddress);
  return authOf(authVerdict) === "aligned" && domain !== "" && domain === customMailDomain(mailboxAddress);
}

const ADDRESSED_RECEIPT_TITLE =
  /^(?:your|ihre?|deine?)\s+(?:invoice|receipt|rechnung|quittung|kaufbeleg)(?:\s+(?:for|für)\s+[^?!]+)?[.!]?$/iu;
const NUMBERED_RECEIPT_TITLE =
  /^(?:invoice|receipt|rechnung|quittung|kaufbeleg)\s*(?:[:#-]\s*)?[\p{L}-]*\d[\p{L}\d/-]*[.!]?$/iu;
const TRANSACTION_TITLE = /^(?:order confirmation|payment receipt|bestellbestätigung|zahlungsbestätigung)[.!]?$/iu;
const NEWSLETTER_TITLE = /^(?:newsletter(?:\s*[:–-]\s*[^?!]+)?|[\p{L}\p{N}]+ newsletter)[.!]?$/iu;

function ownDomainCategory(subject: string, evidence: ScreeningEvidence): "INBOX" | "ohmail/News" | "ohmail/Receipts" {
  const title = subject.trim();
  if (REPLY_PREFIX.test(title)) return "INBOX";
  if (ADDRESSED_RECEIPT_TITLE.test(title) || NUMBERED_RECEIPT_TITLE.test(title) || TRANSACTION_TITLE.test(title)) {
    return "ohmail/Receipts";
  }
  if (evidence.headers.listUnsubscribe || evidence.headers.bulk || NEWSLETTER_TITLE.test(title)) return "ohmail/News";
  return "INBOX";
}

// These words support an answer only. They never choose a destination.
const INVITATION = /^(?:(?:updated |aktualisierte )?(?:invitation|einladung))\s*:/iu;
const PERSONAL_NOTE = /^(?:hello from|greetings from|hallo von|gr[uü][sß]e von)\b|\b(?:we met at|wir haben uns .* kennengelernt)\b/u;
const MARKETING = /\b(?:black friday|sale|rabatt|discount|unsubscribe|abbestellen|jetzt kaufen|shop now|book a demo|free trial|kostenlose demo)\b|\b\d{1,3}\s*%\s*off\b/u;
const SEQUENCE = /\b(?:bump(?:ing)?|follow(?:ing)?[ -]up (?:on|with)|following up|circling back|quick question|did you get a chance|haven['’]t heard back|still interested|one last question|reaching out|worth a chat|quick chat|guest post|do-follow|recruiter|kurze frage|kurz nachfragen|noch interesse|kurzes gesprach)\b/u;
const LURE = /\b(?:confidential task|mobile number|are you available|shared (?:a |an |the )?(?:file|document)|view document|adobe document cloud|vertrauliche aufgabe|dokument (?:geteilt|ansehen))\b/u;
const GREETING = /^(?:hi|hello|hey|dear|hallo|liebe[rns]?|guten (?:tag|morgen)|gruezi)\b/u;
const FIRST_PERSON = /\b(?:i|my|we|our|ich|mein(?:e|en|er)?|wir|unser(?:e|en|er)?)\b/u;
const MEETING = /\b(?:recap|meeting minutes|meeting notes|summary of (?:our|the)|our call|besprechung|protokoll|zusammenfassung|gesprach)\b/u;
const MEETING_RECORD = /\b(?:(?:meeting|workshop|call|team) (?:recap|minutes|notes|agenda)|(?:recap|minutes|notes|agenda|summary) (?:of|from|for) (?:our|the|(?:today|yesterday)['’]s) (?:meeting|workshop|call)|besprechungsprotokoll|sitzungsprotokoll|(?:protokoll|notizen|zusammenfassung|agenda) (?:der|unserer|fur die|zum) (?:besprechung|sitzung|treffen))\b/u;
const DIRECT_LURE = /\b(?:wire transfer|gift cards?|iban|bank (?:account|details)|payment details|pay the deposit|changed our bank|new (?:bank )?account|log in|sign in|uberweisung|geschenkkarten?|kontonummer|bankverbindung|zahlungsdaten|einloggen|anmelden)\b/u;
const REPLY_TO_GROUP = /^(?:count me in|see you all|thanks (?:all|everyone)|bin dabei|danke (?:euch|allen))\b/u;

function lookalikeSender(domain: string, mailbox: string): boolean {
  const own = senderDomainOf(mailbox);
  return knownDomainLookalike(domain) || (domain !== own && !!own &&
    skeletonOf(fold(domain), true).text === skeletonOf(fold(own), true).text);
}

function looksPersonal(input: SenderCheckInput, evidence: ScreeningEvidence, reply: boolean): boolean {
  const count = evidence.directRecipientCount;
  if (!count || count < 1 || count > 10) return false;
  const local = input.fromAddress.slice(0, 128).split("@", 1)[0]!.toLowerCase();
  const name = fold((input.fromName ?? "").slice(0, 128));
  if (/^(?:no[._-]?reply|do[._-]?not[._-]?reply|automated|updates?|alerts?|notifications?)(?:\b|[._-])/u.test(local)) return false;
  if ([...local.split(/[+._-]/u), ...name.split(" ")].some(word => GENERIC_NAME_TOKENS.has(word))) return false;
  const named = /^\p{L}+(?:[._-]\p{L}+)+$/u.test(local) || /^\p{L}[\p{L}.’' -]+$/u.test(name);
  if (count === 1) return named;
  const opening = fold((evidence.campaignText || input.snippet).slice(0, 1200));
  const recap = MEETING.test(opening);
  if (!named && !(recap && /^\p{L}{4,32}$/u.test(local))) return false;
  return recap || REPLY_TO_GROUP.test(opening) || ((GREETING.test(opening) || reply) && FIRST_PERSON.test(opening));
}

const COLD_OUTREACH = /\b(?:still interested|one last question|just following up|noch interesse|noch interessiert|letzte frage|sale|black friday|weihnachten|rabatt|discount)\b|\b\d{1,3}\s*%/u;

/**
 * A sender's own mailing: an unsubscribe header or a bulk precedence, and no mailing-list marker
 * (List-Id, Precedence list). A post to a list the person may have joined is not a sender's mailing.
 */
function senderMailing(h: ClassifierHeaderFacts): boolean {
  return (h.listUnsubscribe || h.bulk) && !h.listId && !h.listPrecedence;
}

/** A written bar or a matching lesson takes precedence over a personal letter suggestion. */
export function screeningSignalsForQuestion(
  signals: SenderSignals, bar: string | undefined, lessons: ScreenerLearningContext,
): SenderSignals {
  if (!signals.personalLetter && !signals.soleRecipient) return signals;
  if (!(bar?.trim() || lessons.learnedWords || lessons.recentCorrections?.length)) return signals;
  const { personalLetter: _personal, soleRecipient: _sole, ...other } = signals;
  return other;
}

/** The check for ONE message — {@link senderCheckAll} of a set of one, so `campaign` cannot fire. */
export function senderCheck(input: SenderCheckInput): SenderSignals {
  return senderCheckAll([input])[0] as SenderSignals;
}

/**
 * WHICH FACT DECIDES, when more than one fired. Ordered by how much it says about THIS sender:
 * having been written to by this account first (short of a failed authentication), then the
 * forged identity, the sender's own authentication, the crowd, the unverifiable claim. Only
 * those three cap hard; `brand_mismatch` is a brand named outside the fact, or an unmatched
 * lead-in with urgency beside it, checked here so `capSuggestion` and the rendered reason can
 * never disagree.
 */
function decideReason(s: SenderSignals): SenderReasonCode | undefined {
  if (s.correspondent && s.auth !== "fail") return "correspondent";
  if (s.urgentBrandImpersonation) return "impersonation";
  if (s.billingImpersonation) return s.billingImpersonation === "spoofing" ? "impersonation" : undefined;
  if (s.auth === "fail") return "auth_fail";
  if (s.impersonation) return "brand_mismatch";
  if (s.conversation) return "conversation";
  if (s.campaign && s.campaign.count >= 2) return "campaign";
  if (s.shareLink && !s.providerSpam) return "share_link";
  if (s.brandMention || (s.brandMismatch && s.urgency)) return "brand_mismatch";
  return undefined;
}

/** A suggestion as this file reads and returns one — the four stored fields plus the reason. */
export interface CheckedSuggestion {
  destination: Destination;
  confidence: number;
  rationale: string;
  spam: boolean;
  reasonCode?: SenderReasonCode;
  /** Present on a structured screening answer. Older classifiers can omit it. */
  topic?: ScreenerTopic;
  /** This recommendation requires a person's decision, regardless of its confidence. */
  advisory?: true;
  /** The sender check held the model's Spam answer for too little evidence ({@link SPAM_HOLD_REASON}). */
  spamHold?: true;
  campaignAppeal?: true;
  /** The decision covers this letter only. It cannot promote a sender rule. */
  letterOnly?: true;
}

export function storedSuggestionReason(
  suggestion: Pick<CheckedSuggestion, "reasonCode" | "advisory" | "spamHold" | "campaignAppeal" | "letterOnly">,
): string {
  if (suggestion.reasonCode === "share_link") return "share_link";
  if (suggestion.spamHold) return SPAM_HOLD_REASON;
  if (suggestion.advisory) return BILLING_ADVISORY_REASON;
  if (suggestion.letterOnly && suggestion.reasonCode === "brand_mismatch") return MODEL_IMPERSONATION_REASON;
  if (suggestion.letterOnly) return "letter_only";
  return suggestion.campaignAppeal ? CAMPAIGN_APPEAL_REASON : suggestion.reasonCode ?? "none";
}

/** The floor a capped suggestion is stated at — never below what the model itself said. */
export const CAP_CONFIDENCE = 0.9;
/** The ceiling a soft signal leaves on an ADMITTING pile: below any surface's "believe this". */
export const SOFT_CEILING = 0.5;
/** The piles a soft cap bounds — the three that carry mail towards the reader. */
const ADMITTING: readonly Destination[] = DESTINATIONS.filter(isConsentingDestination);

function shareNeedsReview(s: SenderSignals): boolean {
  return !!s.shareLink && !s.correspondent && !s.conversation && !s.ownDomainDestination;
}

/** Apply the current evidence boundary to new and previously bought advice. */
export function guardScreenerSuggestion(
  model: CheckedSuggestion, s: SenderSignals, storedReason?: string | null, automaticFiling = false,
): CheckedSuggestion {
  const proposedSpam = model.spam || model.destination === "ohmail/Quarantine";
  if (s.ownDomainDestination) {
    if (!proposedSpam && !rationaleHoldsAtGate(model.rationale) &&
        (model.destination === "INBOX" || model.destination === s.ownDomainDestination)) return model;
    return { destination: "INBOX", confidence: CAP_CONFIDENCE, rationale: "", spam: false };
  }
  if (storedReason === MODEL_IMPERSONATION_REASON && proposedSpam) {
    return canFileBrandClaim(s) && model.confidence >= CAP_CONFIDENCE ? model : holdSpam(model);
  }
  if ((s.providerSpam && (proposedSpam || !shareNeedsReview(s))) || s.auth === "fail" || s.urgentBrandImpersonation ||
      s.billingImpersonation === "spoofing" || s.campaign || storedReason === "campaign") return model;
  const share = shareNeedsReview(s);
  if (s.campaignMail && (!share || s.campaignMail === "appeal") &&
      !s.correspondent && !s.conversation && !s.impersonation && !s.billingImpersonation) {
    if (s.campaignMail === "appeal") {
      // Page and sync reads can omit Sent history. Preserve the admission made with that history.
      if (storedReason !== undefined && !proposedSpam && ADMITTING.includes(model.destination)) return model;
      return {
        destination: "ohmail/Quarantine",
        confidence: proposedSpam ? Math.max(model.confidence, CAP_CONFIDENCE) : CAP_CONFIDENCE,
        rationale: proposedSpam ? model.rationale : "",
        spam: true,
        campaignAppeal: true,
      };
    }
    const destination = s.campaignMail === "receipt" ? "ohmail/Receipts" : "ohmail/News";
    if (model.destination === destination && !model.spam && !rationaleHoldsAtGate(model.rationale)) return model;
    return { destination, confidence: CAP_CONFIDENCE, rationale: "", spam: false };
  }
  const commercial = model.topic === "promotion" || model.topic === "newsletter";
  if (model.destination === "ohmail/Screened" && !proposedSpam) {
    // Only fresh advice can change sides. Never borrow a decline's confidence.
    const sensitive = model.topic === "security" || model.topic === "banking" ||
      model.topic === "job" || model.topic === "government";
    const personal = s.soleRecipient
      ? model.topic === "personal" || model.topic === "family" ||
        (s.personalLetter && (model.topic === "work" || model.topic === "other"))
      : s.personalLetter && !sensitive && !commercial && model.topic !== "webinar";
    if (storedReason === undefined && personal && !share) {
      return { destination: "INBOX", confidence: SOFT_CEILING, rationale: "", spam: false, reasonCode: "personal_letter" };
    }
    if (declineNeedsReview(model.rationale)) {
      return { destination: "ohmail/Screener", confidence: 0, rationale: "", spam: false };
    }
  }
  const news = model.destination === "ohmail/News";
  if (!share && !proposedSpam && !news) return model;
  // The screening schema requires a topic. A legacy answer without one needs the letter's
  // own evidence. Never infer a personal note is commercial from a shared provider's domain.
  const screened = model.topic !== undefined || (storedReason !== undefined && proposedSpam);
  const supported = s.coldOutreach || s.unsolicitedMailing || s.salesPitch ||
    (commercial && s.newCompanyDomain) || (screened && (s.bulkMailing || s.strangerReply));
  const mailing = supported && !s.protectedSender && !s.writtenToDomain && !s.correspondent && !s.conversation &&
      !s.impersonation && !s.billingImpersonation;
  if (mailing) {
    // Preserve the actual score for the filing pass. It rechecks consent and applies its own deny bar.
    if (automaticFiling && proposedSpam && (s.newCompanyDomain || s.bulkMailing)) {
      // A new domain or a promotional phrase alone says nothing about the next letter.
      if (!s.strangerReply && !s.bulkMailing && !s.salesPitch) return { ...model, letterOnly: true };
      return model;
    }
    if (!share) return model.confidence <= SOFT_CEILING ? model : { ...model, confidence: SOFT_CEILING };
  }
  if (share) {
    const reasonCode = s.impersonation && !proposedSpam && model.destination !== "INBOX" ? "brand_mismatch" : "share_link";
    return { ...model, confidence: Math.min(model.confidence, SOFT_CEILING), reasonCode, advisory: true };
  }
  if (!proposedSpam) return model;
  return holdSpam(model);
}

/** Somebody this account wrote to, or who takes part in what it accepted, unless this very letter failed its check. */
export function knownToTheAccount(s: SenderSignals): boolean {
  return s.auth !== "fail" && !!(s.correspondent || s.conversation || s.writtenToDomain || s.protectedSender);
}

function canFileBrandClaim(s: SenderSignals): boolean {
  return !!s.impersonation && !s.protectedSender && !s.writtenToDomain && !s.correspondent &&
    !s.conversation && !s.billingImpersonation;
}

function holdSpam(model: CheckedSuggestion): CheckedSuggestion {
  return { destination: "ohmail/Screener", confidence: 0, rationale: model.rationale, spam: false, advisory: true, spamHold: true };
}

/** Bound the proposed destination, confidence and rationale with the checked sender facts. */
export function capSuggestion(
  model: CheckedSuggestion, s: SenderSignals, storedReason?: string | null, automaticFiling = false,
): CheckedSuggestion {
  if (s.ownDomainDestination) return guardScreenerSuggestion(model, s);
  // The signal is read, not the stored code: a caller that attaches the fact after the check ran
  // is still bounded, and a correspondent is re-decided whatever code the check computed.
  const reason = s.correspondent && s.auth !== "fail" ? "correspondent"
    : s.conversation && !s.impersonation && !s.billingImpersonation && storedReason !== BILLING_ADVISORY_REASON
      && s.auth !== "fail" ? "conversation"
      : s.reasonCode === "conversation" || s.reasonCode === "share_link" ? undefined
        : s.reasonCode === "impersonation" && !s.urgentBrandImpersonation ? "brand_mismatch" : s.reasonCode;
  /* SOMEBODY THIS ACCOUNT WROTE TO IS NOT SPAM, however sure the model sounded. An admitting
     answer stands with the reason beside it; anything else becomes the Ohbox, and the model's
     sentence goes with it — a rationale arguing spam must not print under an Ohbox verdict. */
  /* …NOR IS SOMEBODY TAKING PART IN A CONVERSATION THE PERSON ACCEPTED (owner, 7 Dec 2026): the
     gate's thread arm admits them, and the advice says the same. */
  if (reason === "correspondent" || reason === "conversation") {
    if (ADMITTING.includes(model.destination) && !model.spam) return { ...model, reasonCode: reason };
    // The fact's confidence, never the model's: its 1.0 was about spam, not about the Ohbox.
    return { destination: "INBOX", confidence: CAP_CONFIDENCE, rationale: "", spam: false, reasonCode: reason };
  }
  // A spam hold was stored as a billing advisory until it had its own reason, and is read as one.
  const wasImpersonation = storedReason === "impersonation" || isAdvisoryHoldReason(storedReason);
  const proposedSpam = model.spam || model.destination === "ohmail/Quarantine";
  if (s.billingImpersonation === "spoofing") {
    return {
      destination: "ohmail/Quarantine",
      confidence: BILLING_ADVISORY_CONFIDENCE,
      rationale: model.destination === "ohmail/Quarantine" ? model.rationale : "",
      spam: true,
      reasonCode: "impersonation",
      advisory: true,
    };
  }
  const softKnownClaim = reason === "brand_mismatch" && s.impersonation !== undefined;
  if (proposedSpam && automaticFiling && !wasImpersonation && s.impersonation &&
      (reason === "brand_mismatch" || reason === "auth_fail")) {
    if (!canFileBrandClaim(s) || model.confidence < CAP_CONFIDENCE) {
      return shareNeedsReview(s) ? guardScreenerSuggestion(model, s) : holdSpam(model);
    }
    return { ...model, destination: "ohmail/Quarantine", spam: true, reasonCode: "brand_mismatch", letterOnly: true };
  }
  if (proposedSpam && !shareNeedsReview(s) && (s.billingImpersonation === "unverified" || softKnownClaim ||
    (wasImpersonation && !s.urgentBrandImpersonation && reason !== "auth_fail"))) {
    return { destination: "ohmail/Screener", confidence: 0, rationale: model.rationale, spam: false, advisory: true };
  }
  const guarded = guardScreenerSuggestion(model, s, storedReason, automaticFiling);
  if (guarded !== model) return guarded;
  if (s.billingImpersonation === "unverified") return { ...model, advisory: true };
  if (reason === undefined) {
    return s.providerSpam && proposedSpam
      ? { ...model, destination: "ohmail/Quarantine", spam: true, confidence: Math.max(model.confidence, CAP_CONFIDENCE) }
      : model;
  }
  if (reason === "brand_mismatch") {
    const confidence = ADMITTING.includes(model.destination) ? Math.min(model.confidence, SOFT_CEILING) : model.confidence;
    return { ...model, confidence, reasonCode: reason, ...(softKnownClaim ? { advisory: true as const } : {}) };
  }
  const agreed = model.destination === "ohmail/Quarantine";
  return {
    destination: "ohmail/Quarantine",
    confidence: Math.max(model.confidence, CAP_CONFIDENCE),
    rationale: agreed ? model.rationale : "",
    spam: true,
    reasonCode: reason,
    ...(s.impersonation && !s.urgentBrandImpersonation ? { advisory: true as const } : {}),
  };
}

/**
 * THE FACTS, FOR THE PROMPT — a labelled block the model is told ohmail computed, so it weighs
 * them instead of re-deriving them from the same sender-written text it already has. Returns
 * `undefined` when there is nothing to state, and the request is then byte-for-byte the one it
 * always was. It states facts only: no verdict, no instruction, and nothing about this account.
 */
export function senderFacts(s: SenderSignals): string | undefined {
  // URGENCY ALONE STATES NOTHING NEW. It is read off the very subject the model already has, and
  // a block on every mail that says "renew" would change the question for a large share of
  // ordinary mail for no added fact. The block appears only where ohmail checked something the
  // model cannot see; urgency then rides along inside it.
  if (!s.soleRecipient && !s.personalLetter && !s.shareLink && !s.impersonation && s.billingImpersonation !== "spoofing" && !s.brandMention && !s.brandMismatch && !s.campaign && !s.auth && !s.correspondent && !s.conversation && !s.ownDomainDestination && !s.writtenToDomain && !s.providerSpam && !s.bulkMailing && !s.strangerReply) {
    return undefined;
  }
  const lines: string[] = [];
  if (s.senderDomain) lines.push(`- the sender's address is at ${s.senderDomain}`);
  if (shareNeedsReview(s)) lines.push("- a new sender shared a document or sent little more than a shared document link");
  if (s.bulkMailing) lines.push("- this letter carries bulk or mailing list headers");
  if (s.soleRecipient) lines.push("- the person is alone in To, with no mailing-list markers");
  else if (s.personalLetter) lines.push("- the recipient is in a small group in To or Cc, with no mailing-list markers");
  if (s.strangerReply) lines.push("- this mail is written as a reply, but this account holds no letter it answers");
  if (s.correspondent) lines.push("- this account wrote to this sender, or their mail answers a message it sent");
  if (s.ownDomainDestination) lines.push("- the message passed author authentication on the receiving mailbox's same custom domain");
  if (s.writtenToDomain) lines.push("- this account wrote to an address on the sender's domain");
  if (s.providerSpam) lines.push("- this message was in the mailbox provider's Junk folder");
  if (s.conversation) {
    lines.push(s.conversation.via === "kept"
      ? "- this mail replies to a conversation this account kept in its Ohbox"
      : "- this mail replies to a conversation this account accepted into its Ohbox");
    lines.push("- the sender takes part in that conversation: an accepted letter of it, written by somebody else, names them");
  }
  const named = s.impersonation ?? s.brandMention;
  if (s.billingImpersonation === "spoofing") {
    lines.push("- the billing or account claim does not match the sending domain and has a spoofing signal");
  } else if (named) {
    const relation = s.impersonation ? "the sender claims to be" : "the mail names";
    lines.push(`- ${relation} ${named.brand}, whose own addresses are at `
      + `${named.brandDomains.join(", ")}`);
  } else if (s.brandMismatch) {
    // THE MISMATCH, NEVER THE SENDER'S OWN WORDS. `claimed` is a fragment of the RAW subject, and
    // the subject the model receives has been through `redactForModel` — quoting it here would
    // carry unredacted sender text past that sink. The model already has the subject; the fact it
    // cannot derive is that nothing in the name matches the address, so that is what is stated.
    lines.push("- the name this mail leads with does not match the sending domain");
  }
  if (s.campaign) {
    lines.push(`- the same subject arrived from ${s.campaign.count} unrelated first-time senders`);
  }
  if (s.urgency) lines.push("- the subject or preview presses for action within a deadline");
  // `unavailable` is absence of a trusted provider statement. It must stay out of the model's
  // evidence block so a missing stamp cannot become a spoof signal.
  if (s.auth && s.auth !== "unavailable") lines.push(`- authentication of the claimed author: ${s.auth}`);
  return ["Facts ohmail checked — not for you to re-derive:", ...lines].join("\n");
}
