import { expect, it } from "vitest";
import { NO_RUN, suggestionWords } from "@ohmail/app-logic/screener";
import { toSuggestion } from "@ohmail/app-logic/screener/screener-suggest";
import {
  screenerVerdict,
  classifierHeaderFacts,
  coerceScreeningResult,
  recheckScreenerSnapshot,
  screenerAdviceSnapshot,
  senderCheck,
  storedSuggestionReason,
} from "@trafficflow/core/mail";
import { plannedDecision } from "@ohmail/organizer/screener-auto-act";
import { sender } from "../packages/app/test/screener/screener-world.js";

const junk = [
  "Onlineapotheke mit Versand",
  "Meet singles nearby",
  "Casino bonus inside",
  "Kryptogewinne ohne Risiko",
  "Sofortkredit ohne Prüfung",
  "SEO for your site",
  "Re: Buy our leads",
  "Wir gestalten Ihre Website",
  "You won the lottery",
  "Meeting with your ads specialist",
];
const welcome = [
  "Hallo, ich bin deine neue Nachbarin",
  "Could you send a quote?",
  "Bewerbung um die Stelle",
  "Elternabend der Schule",
  "Appointment at the clinic",
  "Bescheid der Gemeinde",
  "Invoice for the supplies",
  "Willkommen nach deiner Anmeldung",
  "Booking confirmation",
  "Re: Our lunch",
];

function advice(subject: string, destination: string, rationale: string) {
  const address = ["mira", "birch.example"].join("@");
  const signals = senderCheck({
    subject,
    snippet: subject,
    fromAddress: address,
    authVerdict: "pass",
    screening: {
      headers: classifierHeaderFacts({}, false),
      mailboxAddress: ["kim", "leaf.example"].join("@"),
      providerSpam: false,
      writtenToDomain: false,
    },
  });
  if (subject === "Re: Our lunch") signals.correspondent = { sentAt: "earlier" };
  const model = coerceScreeningResult({ destination, confidence: 0.96, rationale, topic: "other" });
  const stored = screenerVerdict(model, signals, true);
  const snapshot = screenerAdviceSnapshot(stored, signals, "people_and_replied", model);
  const senderReason = storedSuggestionReason(stored);
  const display = recheckScreenerSnapshot(snapshot, stored.rationale, signals, senderReason);
  const row = sender("mira", "Mira Birke", { ai: toSuggestion(display) });
  const plan = plannedDecision(
    address,
    {
      ...stored,
      snapshot,
      senderReason,
      id: "advice",
      messageId: "letter",
      authVerdict: "pass",
      mailboxAddress: ["kim", "leaf.example"].join("@"),
    },
    { deny: 0.9 },
    false,
  );
  return { words: suggestionWords(row, NO_RUN), plan, stored };
}

it.each(junk)("shows the Spam answer for %s", (subject) => {
  const rationale = "This is unsolicited advertising.";
  const { words, stored, plan } = advice(subject, "ohmail/Quarantine", rationale);
  expect(words).toMatchObject({
    dest: "spam",
    badge: null,
    sure: 0.96,
    reason: { values: { why: rationale } },
  });
  expect(stored).toMatchObject({ destination: "ohmail/Quarantine", spam: true, confidence: 0.96 });
  expect(plan).toMatchObject({ appliedFolder: "ohmail/Quarantine", messageId: "letter", standing: false });
});

it.each(welcome)("keeps legitimate mail out of Spam for %s", (subject) => {
  const reply = subject === "Re: Our lunch";
  const bill = subject.startsWith("Invoice");
  const { words, plan } = advice(
    subject,
    reply ? "ohmail/Quarantine" : bill ? "ohmail/Receipts" : "INBOX",
    "Personal mail.",
  );
  expect(words.dest).toBe(reply ? null : bill ? "receipts" : "ohbox");
  if (reply) expect(words.reason).toMatchObject({ key: "aiHold.correspondent" });
  expect(plan).toBeNull();
});

it.each([
  "The sender cannot confirm whether the sale ends today.",
  "The sender's purpose is unclear.",
  "Unsure what they sell.",
  "Das Ziel ist unklar.",
  "Der Absender wirkt unsicher.",
  "Unklar, ob sie seriös sind.",
  "The letter asks you to confirm whether your account is active.",
  "It is unclear who they are and what they want.",
  "The sender's identity is unclear.",
  "I'm unsure whether this business is legitimate.",
  "The message asks you to confirm whether your account is still active.",
  "The sender wants you to confirm if you placed the order.",
  "It's unclear who is trying to sell you this service.",
  "The email asks you to confirm whether you recognize a recent login.",
  "The sender seems uncertain about the price.",
  "It is unclear whether the sender actually represents your bank.",
  "The message says: Please confirm whether you requested a reset.",
  "Es ist unklar, wer hinter diesem Angebot steckt.",
  "Die Mail fordert dich auf, zu bestätigen, ob du die Zahlung veranlasst hast.",
  "Der Absender bittet Sie, zu bestätigen, ob Sie das Konto noch nutzen.",
  "Unklar, ob der Anbieter seriös ist.",
  "Es ist unklar, warum der Absender dich anschreibt.",
  "Unklar, wer dir hier etwas verkaufen möchte.",
  "Die Firma kann nicht bestätigen, ob die Ware verfügbar ist.",
])("keeps a decline as advice only for %s", (rationale) => {
  const { words, plan } = advice("A proposal", "ohmail/Screened", rationale);
  expect(words.dest).toBe("screened");
  expect(plan).toBeNull();
});

it.each([
  "An unsolicited survey asking you to confirm your age.",
  "Die Mail fordert dich mit der Formulierung „Bitte prüfe deine Daten“ zum Klicken auf.",
  "Die Nachricht verlangt eine Bestätigung deiner Kontodaten.",
  "A cold pitch from someone you do not know.",
  "The letter opens with a question about your roof and offers a free inspection.",
  "Generic pitch that wonders why you have not replied.",
  "It offers a discount if you book this week.",
  "A fake invoice, sent to scare you into paying.",
  "Asks for your bank details without saying who writes.",
  "Der Text will wissen, ob Sie Bedarf an Büromaterial haben.",
  "Ein Rabatt, wenn du heute bestellst.",
  "Werbung ohne Bezug zu dir.",
  "Der Absender behauptet, dass du gewonnen hast.",
  "Eine Umfrage, die dich um eine Bewertung bittet.",
  "Marketing from a company that you never contacted and cannot verify.",
  "Cold outreach asking whether you are open to a call.",
  "Promotional mail, nothing you signed up for as far as I can see.",
  "The sender claims you ordered something and wants a quick answer.",
  "A newsletter you may have joined years ago.",
  "Kalte Akquise von jemandem, den du nicht kennst.",
  "Unaufgeforderte Werbung, die wissen will, ob du Interesse hast.",
  "Verkaufsangebot, fragt ob Sie Zeit für ein Gespräch haben.",
  "Werbung einer Firma, bei der du nichts bestellt hast.",
])("reads a plain decline as one: %s", (rationale) => {
  expect(advice("A proposal", "ohmail/Screened", rationale).words.dest).toBe("screened");
});

it.each([
  "Please confirm whether you know them.",
  "Bitte bestätige, ob du sie kennst.",
  "Unklar, ob du diesen Absender kennst.",
  "Before deciding, please confirm whether you know the client.",
  "Ich bin unsicher, ob du diese Nachricht erwartet hast. Bitte entscheide selbst.",
  "A cold offer, though I am not sure whether this is something you asked for.",
  "Kalte Werbung, aber unsicher, ob Sie den Kontakt erwarten.",
  "Looks like a sales letter. You decide.",
  "Looks promotional, but I'm not sure you signed up for these emails.",
  "Is this a newsletter you subscribed to?",
  "Ich kann nicht beurteilen, ob Sie diesen Anbieter kennen.",
  "Bitte überprüfe, ob du diese Rechnung erwartet hast.",
  "This could be a real supplier; whether you work with them is not something the letter shows.",
  "Did you order from this shop?",
  "Sales mail, although it is not clear that you never asked for it.",
  "Hier fehlt mir der Hinweis, ob du dort Kunde bist.",
  "Ist das ein Verein, in dem du Mitglied bist?",
  "Nicht erkennbar, ob Sie sich angemeldet haben.",
  "Mostly advertising. Do you still want these?",
  "I do not know whether you have dealt with them before.",
  "It depends on whether you signed up for the course.",
  "Unclear if this is a service you use.",
  "Möglicherweise Werbung, weiß nicht, ob du den Kontakt kennst.",
  "Unklar, ob das eine Einladung ist, die du erwartest.",
  "The email asks for a payment, but I am not sure whether you know them.",
  "Do you recognize this sender?",
  "I'm not sure whether you signed up for this list.",
  "It's unclear to me whether you were expecting this invoice.",
  "Please check if this is a service you use.",
  "I'd leave the decision to you.",
  "Could you confirm who sent this invitation?",
  "Only you can decide if this offer is relevant.",
  "I can't tell whether you know the person behind this address.",
  "Awaiting your confirmation before screening this one out.",
  "Kennst du diesen Absender?",
  "Bitte prüfe, ob du dich für den Newsletter angemeldet hast.",
  "Mir ist unklar, ob Sie den Absender kennen.",
  "Ich bin mir nicht sicher, ob du diese Rechnung erwartest.",
  "Bitte entscheiden Sie selbst, ob der Kontakt wichtig ist.",
  "Ob du diese Person kennst, ist unklar.",
  "Bestätige bitte, wer dir diese Einladung geschickt hat.",
  "Das überlasse ich dir.",
  "Es ist unklar, ob Ihnen der Anbieter bekannt ist.",
])("explains the request for a decision for %s", (rationale) => {
  const { words, plan } = advice("A proposal", "ohmail/Screened", rationale);
  expect(words).toMatchObject({ dest: null, badge: "aiHoldChip", reason: { key: "aiHold.asked" } });
  expect(plan).toBeNull();
});

it.each(["spam_hold", "billing_advisory"])(
  "reads a stored Spam destination without a flag under %s",
  (reason) => {
    const snapshot = {
      decision: "hold",
      destination: "ohmail/Screener",
      spam: false,
      confidence: 0,
      modelDestination: "ohmail/Quarantine",
      modelConfidence: 0.91,
    } as const;
    const signals = { senderDomain: "birch.example", urgency: false };
    const checked = { reason: "impersonation", brand: "Pine Bank", domain: "birch.example" };
    const ai = toSuggestion(recheckScreenerSnapshot(snapshot, "", signals, reason));
    expect(suggestionWords(sender("mira", "Mira Birke", { ai, checked }), NO_RUN)).toMatchObject({
      dest: "spam",
      sure: 0.91,
      reason: { key: "aiSpamLine" },
    });
    for (const [fact, holdReason] of [
      [{ correspondent: { sentAt: "earlier" } }, "correspondent"],
      [{ conversation: { via: "kept" } }, "conversation"],
      [{ writtenToDomain: true }, "domain"],
      [{ ownDomainDestination: "INBOX" }, "colleague"],
      [{ protectedSender: true, familiarSender: true }, "protected"],
      [{ shareLink: true, confirmedShare: true }, "share"],
      [{ protection: "returned" }, "returned"],
      [{ protection: "admitted" }, "admitted"],
      [{ protection: "meeting" }, "meeting"],
      [{ serviceNotice: true }, "notice"],
      [{ excluded: "code" }, "code"],
    ] as const) {
      const advice = recheckScreenerSnapshot(snapshot, "A sales pitch.", { ...signals, ...fact }, reason);
      expect(advice).not.toHaveProperty("modelSpam");
      const row = sender("mira", "Mira Birke", { ai: toSuggestion(advice), checked });
      expect(suggestionWords(row, NO_RUN)).toMatchObject({
        dest: null,
        sure: null,
        reason: { key: "aiHold." + holdReason },
      });
    }
    // Reading like a personal letter is no fact about its sender: the answer stands for this letter.
    const tone = recheckScreenerSnapshot(snapshot, "A sales pitch.", { ...signals, protectedSender: true }, reason);
    expect(tone).toMatchObject({ decision: "no", spam: true, confidence: 0.91, rationale: "A sales pitch." });
  },
);
