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
const SERVICE = /\b(?:steuerbescheid|bescheid|serviceportal|(?:ihr|dein) antrag|your application|government portal|government service|e[ -]service|terminbest[aä]tigung|sicherheitswarnung|account alert|security alert|verification code|best[aä]tigungscode|reset (?:your )?password|password reset|passwort zur[uü]cksetzen|(?:confirm|verify) (?:your )?e[ -]?mail|best[aä]tige(?:n sie)? (?:deine |ihre )?e[ -]?mail(?:[ -]?adresse)?|(?:anmeldung|e[ -]?mail(?:[ -]?adresse)?) best[aä]tigen|welcome to|willkommen bei|shipped|versandt|versendet|lieferung|(?:package|parcel|shipment) is on (?:its|the) way)\b/u;

/** The words say the letter is a receipt or a service notice about the reader's own business. */
export function transactionalText(text: string): "receipt" | "service" | undefined {
  const folded = foldForMatch(text);
  if (RECEIPT.test(folded)) return "receipt";
  if (SERVICE.test(folded)) return "service";
  return undefined;
}

/*
 * A STRANGER'S SALES PITCH, by its shape: the writer OFFERS their own service to businesses, AND
 * proposes a sales step aimed at the READER'S OWN BUSINESS (an analysis, audit or first
 * consultation of their company or website, offered free). Everyday steps are not enough: clients,
 * suppliers, recruiters, journalists and partners also book calls, arrange appointments and want to
 * work with the reader, and many of them say what their own company does. A writer asking for the
 * reader's services, a job, or a quote is a prospective client or an applicant, and a writer
 * answering the reader's own enquiry is a supplier the reader asked; neither is a pitch.
 * German and English, on folded text (no diacritics, lower case; "fuer" and "ae" typed out too).
 */
const FOR = "fu(?:e)?r";
const OFFER = [
  // "ein Team, das Erklärfilme für Unternehmen produziert", "wir helfen Firmen ...", "I work in a team that creates videos for companies"
  new RegExp(`\\b(?:wir|ich|unser(?:e|em)? (?:team|agentur|studio)|einem? (?:kleinen? )?(?:team|agentur|studio|firma))\\b[^.!?]{0,90}?\\b${FOR} (?:unternehmen|firmen|kmus?|betriebe|marken|onlineshops|praxen|kanzleien|hotels|restaurants)\\b`, "u"),
  /\bwir (?:helfen|unterstutzen|unterstuetzen|begleiten|erstellen|entwickeln|produzieren|bieten)\b[^.!?]{0,60}?\b(?:unternehmen|firmen|kmus?|betrieben?|marken)\b/u,
  /\b(?:beispiele|referenzen|arbeitsproben|kundenstimmen|fallstudien)\b[^.!?]{0,60}?\b(?:auf|unter) unserer (?:website|webseite|homepage|seite)\b/u,
  /\b(?:we|i|our team|my team|a (?:small )?(?:team|studio|agency))\b[^.!?]{0,60}?\b(?:help|helps|create|creates|build|builds|make|makes|produce|produces|design|designs|offer|offers|provide|provides)\b[^.!?]{0,60}?\b(?:for )?(?:companies|businesses|brands|startups|agencies|founders)\b/u,
  /\b(?:examples|case studies|samples|our portfolio)\b[^.!?]{0,60}?\bon our (?:website|site)\b/u,
  /\b(?:companies|businesses|brands) like yours\b/u,
];
const CONSULTATION = "analyse|potenzialanalyse|audit|check|erstgesprach|erstgespraech|beratung|demo";
const SALES_STEP = [
  // "eine Analyse Ihres Unternehmens", "ein Erstgespräch für Ihr Unternehmen"
  new RegExp(`\\b(?:${CONSULTATION})\\b[^.!?]{0,40}?\\b(?:ihres|ihrer|ihrem|ihr|ihre|${FOR} ihr|${FOR} ihre) (?:unternehmens?|firma|website|webseite|marke|shops?|betriebs?)\\b`, "u"),
  // "ein kostenloses Erstgespräch", "eine unverbindliche Analyse"
  new RegExp(`\\b(?:kostenlose[nsmr]?|unverbindliche[nsmr]?|gratis)\\b[^.!?]{0,30}?\\b(?:${CONSULTATION})\\b`, "u"),
  /\bfree (?:audit|analysis|consultation|assessment|strategy (?:call|session))\b/u,
  /\b(?:audit|analysis|review|assessment) of your (?:business|company|website|brand|store|shop)\b/u,
];
// A short call is a sales step only when it is pitched at "companies like yours".
const LIKE_YOURS_CALL = /\b(?:companies|businesses|brands) like yours\b[^]{0,300}?\b(?:quick|short|brief|\d+[- ]min(?:ute)?s?) (?:call|chat)\b|\b(?:quick|short|brief|\d+[- ]min(?:ute)?s?) (?:call|chat)\b[^]{0,300}?\b(?:companies|businesses|brands) like yours\b/u;
// An answer to the reader's own enquiry (a web form leaves no Sent copy to make the writer a
// correspondent) is no pitch, whatever it offers.
const REQUEST = /\b(?:dank(?:e)? fu(?:e)?r ihre anfrage|thank(?:s| you) for your (?:enquiry|inquiry|request)|as requested|wir suchen|ich suche|suchen wir|\w*bewerbung|bewerbe mich|(?:ihre|ihrer|eure|eurer) (?:stellen)?ausschreibung|ein angebot (?:machen|zusenden|schicken)|offerte (?:fu(?:e)?r uns|machen|senden|zusenden)|we are looking for|we're looking for|i am looking for|i'm looking for|looking to hire|send us a quote|a quote for|apply(?:ing)? for|my application|job (?:posting|opening|ad)\b|vacancy)/u;

/** The words make a stranger's sales pitch: an offer of the writer's service and a sales step for the reader's business. */
export function salesPitchText(text: string): boolean {
  const folded = foldForMatch(text.length > CAMPAIGN_TEXT_LIMIT ? text.slice(0, CAMPAIGN_TEXT_LIMIT) : text);
  if (REQUEST.test(folded) || transactionalText(folded)) return false;
  return OFFER.some((p) => p.test(folded)) && (SALES_STEP.some((p) => p.test(folded)) || LIKE_YOURS_CALL.test(folded));
}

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
  const transactional = transactionalText(text);
  if (transactional) return transactional;
  if (input.headers.attachments || /^(?:re|aw|fw|fwd|wg):/u.test(text)) return undefined;
  return "appeal";
}
