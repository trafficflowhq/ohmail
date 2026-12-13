import type { ClassifierHeaderFacts } from "./classify-prompt.js";
import { foldForMatch } from "./text-fold.js";

export const CAMPAIGN_TEXT_LIMIT = 16_384;

const PETITION = /\b(?:petition(?:en|s)?|unterschriftensammlung)\b/u;
const SIGN = /\b(?:sign (?:this|the|our) petition|petition(?: jetzt)? (?:unter)?zeichnen|petition(?: jetzt)? unterschreiben|jetzt (?:unterzeichnen|unterschreiben))\b/u;
const DONATE = /\b(?:donate (?:now|today)|make a donation|jetzt spenden|spenden sie jetzt|spende jetzt)\b/u;
const AMBIGUOUS_ASK = /\b(?:give (?:now|today)|spenden sie)\b/u;
const FUNDRAISING = /\b(?:fundrais(?:er|ing)|donations?|donors?|donate|spendenaktion|spendenaufruf|spendenziel|geldspende|euro|dollars?)\b/u;
const SUBSCRIBE = /\b(?:unsubscribe|abbestellen|abmelden)\b/u;
const BULLETIN = /^(?:newsletter|news|bulletin|kampagne|campaign|updates)(?:[+._-][^@]*)?@/iu;
const RECEIPT = /\b(?:receipt|invoice|order confirmation|order number|your order|your purchase|payment received|payment was received|thank you for (?:your order|shopping)|your booking|shipping confirmation|payment confirmation|booking confirmation|ihre bestellung|deine bestellung|bestellnummer|ihren einkauf|deinen einkauf|zahlung(?: ist)? eingegangen|ihre lieferung|bestellbest[aä]tigung|zahlungsbest[aä]tigung|versandbest[aä]tigung|buchungsbest[aä]tigung|rechnung|quittung|kaufbeleg)\b/u;
const SERVICE = /\b(?:steuerbescheid|bescheid|serviceportal|(?:ihr|dein) antrag|your application|government portal|government service|e[ -]service|terminbest[aä]tigung|sicherheitswarnung|account alert|security alert|verification code|best[aä]tigungscode)\b/u;

/** Require both bulk distribution and an explicit appeal. A remote image tells us neither. */
export function campaignMail(input: {
  fromAddress: string;
  subject: string;
  text: string;
  headers: ClassifierHeaderFacts;
}): "appeal" | "receipt" | "service" | undefined {
  const subject = input.subject.slice(0, 512);
  const body = input.text.length > CAMPAIGN_TEXT_LIMIT
    ? input.text.slice(0, CAMPAIGN_TEXT_LIMIT / 2) + " " + input.text.slice(-CAMPAIGN_TEXT_LIMIT / 2)
    : input.text;
  const text = foldForMatch(subject + " " + body);
  if (!(input.headers.bulk || input.headers.listId || input.headers.listPrecedence || input.headers.listUnsubscribe ||
    (BULLETIN.test(input.fromAddress) && SUBSCRIBE.test(text)))) return undefined;
  const fundraising = DONATE.test(text) || (AMBIGUOUS_ASK.test(text) && FUNDRAISING.test(text));
  if (!fundraising && !(PETITION.test(text) && SIGN.test(text))) return undefined;
  // An appeal in a footer does not change the purpose of a receipt or service notice.
  if (RECEIPT.test(text)) return "receipt";
  if (SERVICE.test(text)) return "service";
  if (input.headers.attachments || /^(?:re|aw|fw|fwd|wg):/u.test(text)) return undefined;
  return "appeal";
}
