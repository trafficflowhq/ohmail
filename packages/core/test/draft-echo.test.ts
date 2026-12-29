import { describe, expect, it } from "vitest";
import { draftWithoutEcho, echoGuard, wordsBesideLetters } from "../src/draft-echo.js";
import { draftSystemPrompt, draftUserPayload } from "../src/draft-prompt.js";
import type { DraftInput, StoredLetter } from "../src/draft-port.js";
import { ModelDeclinedError } from "../src/model-declined.js";

/**
 * A DRAFT IS NEVER A RECEIVED LETTER: what the guard refuses, what it lets through, what it holds back while the words
 * still arrive, and which part of a text is the person's own where a letter stands in it.
 */
const from = (address: string, fromName: string | null, text: string, own = false): StoredLetter => ({ from: address, fromName, text, own });
const THANKS = "Liebe Frau Lindner\n\nHerzlichen Dank für die ausführlichen Erklärungen zur neuen Regelung. Damit ist für mich alles klar. "
  + "Ich wünsche Ihnen einen schönen Tag.\n\nFreundliche Grüsse\nMoritz Vogt";
const EXPLAINED = "Lieber Herr Vogt\n\nDie Frist beginnt mit dem Eingang der Unterlagen und dauert dreissig Tage. Danach erhalten Sie von uns "
  + "eine schriftliche Bestätigung.\n\nFreundliche Grüsse\nSabine Lindner";
const ASKED = "Guten Tag Frau Lindner\n\nHerr Vogt hat mich gebeten, Ihnen die Liste der Teilnehmenden zu schicken. Sie finden sie im Anhang.\n\n"
  + "Beste Grüsse\nKathrin Brandt";

/** The letter without its greeting and its name, so that only the words themselves can tell it. */
const SENTENCES = THANKS.split("\n\n")[1]!;

const letter = (stored: StoredLetter) => ({ from: stored.from, fromName: stored.fromName, snippet: stored.text.slice(0, 200), stored });
const input = (
  answered = from("m.vogt@verein.example", "Moritz Vogt", THANKS),
  earlier = [from("s.lindner@amt.example", "Sabine Lindner", EXPLAINED, true), from("k.brandt@verein.example", "Kathrin Brandt", ASKED)],
): DraftInput => ({
  incoming: { subject: "AW: Frist", ...letter(answered) },
  context: { kbEntries: [], threadMessages: earlier.map((one) => ({ ...letter(one), writtenByOwner: one.own })) },
});
const refuses = (body: string, asked = input()): boolean => echoGuard(asked).refuses(body);

describe("what is refused", () => {
  it.each([
    ["the letter word for word", THANKS],
    ["the letter on one line, in other capitals and with other marks", THANKS.replace(/\s+/g, " ").toUpperCase().replaceAll(".", " –")],
    ["the letter from its first sentence to its last", SENTENCES],
    ["the letter with two words of its own, before it, behind it or at both ends", `Mein Vorschlag: ${SENTENCES}`],
    ["the same, behind it", `${SENTENCES} Alles Gute!`],
    ["the same, at both ends", `Antwort: ${SENTENCES} Gruss`],
    ["the letter with a sentence of its own before it", `Hier ist mein Vorschlag.\n\n${THANKS}`],
    ["the letter between sentences of its own",
      `Hier ist mein Vorschlag für die Antwort.\n\n${THANKS.replace("Moritz Vogt", "")}\n\nMelden Sie sich bitte, falls etwas fehlt.`],
    ["an earlier letter somebody else wrote", ASKED],
    ["a new text signed as the sender", "Guten Tag\n\nGern geschehen, das freut mich.\n\nFreundliche Grüsse\nMoritz Vogt"],
    ["a new text signed with the sender's first name", "Guten Tag\n\nGern geschehen, das freut mich.\n\nMoritz"],
    ["a new text that greets the person as the sender did", "Liebe Frau Lindner\n\nVielen Dank, dass Sie mir alles so gut erklärt haben."],
  ])("%s", (_name, body) => {
    expect(refuses(body)).toBe(true);
  });

  it("a letter with a line of its own that looks like the heading of an older one, and the words above a real heading", () => {
    const moving = "Umzug unserer Werkstatt\nVon: zweiter Stock im Hauptgebäude\nNach: blaues Haus gegenüber dem Park\n"
      + "Können Sie am Montagmorgen einen Wagen schicken?\nMoritz Vogt";
    for (const [head, there] of [["Von:", "Nach:"], ["From:", "To:"], ["De :", "À :"]]) {
      const text = moving.replace("Von:", head!).replace("Nach:", there!);
      const asked = input(from("mail@verein.example", null, text), []);
      expect(refuses(text, asked)).toBe(true);
      expect(refuses(text.replace("\nMoritz Vogt", ""), asked)).toBe(true);
    }
    const older = `${THANKS}\n\nVon: Sabine Lindner\nGesendet: Montag\n\n${EXPLAINED}`;
    expect(refuses(THANKS.replace("Moritz Vogt", "S. L."), input(from("mail@verein.example", null, older), []))).toBe(true);
  });

  it("an older letter that the answered one quotes", () => {
    const quoting = `${THANKS}\n\nAm 28. Dezember schrieb Sabine Lindner <s.lindner@amt.example>:\n${EXPLAINED.replace(/^/gm, "> ")}`;
    expect(refuses(EXPLAINED, input(from("m.vogt@verein.example", "Moritz Vogt", quoting), []))).toBe(true);
  });

  it("what the model was given of the letter, where that reads differently", () => {
    const { incoming, context } = input();
    const snippet = "Der Verein trifft sich am ersten Montag im Mai zum Aufräumen am See, und wer mitkommt, bringt bitte Handschuhe und gute Laune mit.";
    expect(refuses(snippet, { incoming: { ...incoming, snippet }, context })).toBe(true);
    expect(refuses(snippet, { incoming, context })).toBe(false);
  });

  it("a letter of twenty words and more under a single word of thanks, although it can be meant as a confirmation", () => {
    const asked = "The office is closed on Friday because of the move. The new keys are at the front desk from Monday on.";
    expect(refuses(`Understood: ${asked}`, input(from("p.keller@verein.example", "Petra Keller", asked)))).toBe(true);
    expect(refuses(`Thanks, I have noted: ${asked}`, input(from("p.keller@verein.example", "Petra Keller", asked)))).toBe(false);
  });

  it("the letter it answers, also where the person wrote it", () => {
    expect(refuses(EXPLAINED, input(from("s.lindner@amt.example", "Sabine Lindner", EXPLAINED, true), []))).toBe(true);
  });

  it("a signature the sender only wrote under the letter", () => {
    const asked = input(from("m.vogt@verein.example", null, THANKS.replace("Moritz Vogt", "Dr. Moritz Vogt")), []);
    expect(refuses("Guten Tag\n\nGern geschehen.\n\nFreundliche Grüsse\nDr. Moritz Vogt", asked)).toBe(true);
  });
});

describe("what is let through", () => {
  it.each([
    ["a short answer to a thank-you", "Lieber Herr Vogt\n\nGern geschehen. Ich wünsche Ihnen ebenfalls einen schönen Tag.\n\nFreundliche Grüsse\nSabine Lindner"],
    ["the wish given back, and nothing else", "Ich wünsche Ihnen einen schönen Tag.\n\nFreundliche Grüsse"],
    ["an answer that quotes one sentence",
      "Lieber Herr Vogt\n\nSie schreiben: «Damit ist für mich alles klar.» Eine Sache fehlt noch, die Unterschrift auf der zweiten Seite. "
      + "Schicken Sie mir das Blatt bitte bis Freitag zurück.\n\nFreundliche Grüsse\nSabine Lindner"],
    ["the person's own earlier words said again", EXPLAINED],
    ["an answer that names the sender in its last sentence", "Gern geschehen.\n\nBis bald und danke, Moritz"],
    ["one word", "Danke!"],
    ["the letter with three words of its own", `Hier mein Vorschlag: ${SENTENCES}`],
    ["the letter with a word of its own in the middle", SENTENCES.replace("Damit ist", "Damit ist nun")],
  ])("%s", (_name, body) => {
    expect(refuses(body)).toBe(false);
  });

  it("a letter of fewer than twenty words given back unchanged, by design, and no longer one", () => {
    const words = SENTENCES.split(" ");
    for (const [count, refused] of [[19, false], [20, true]] as const) {
      const asked = words.slice(0, count).join(" ");
      expect(refuses(asked, input(from("mail@verein.example", null, asked), []))).toBe(refused);
      expect(refuses(asked)).toBe(refused);
    }
    expect(refuses("Wann kommst du?", input(from("mail@verein.example", null, "Wann kommst du?"), []))).toBe(false);
  });

  it("the same good wishes sent back", () => {
    const wishes = "Ich wünsche Ihnen schöne Feiertage und einen guten Rutsch ins neue Jahr.\n\nFreundliche Grüsse";
    const asked = input(from("m.vogt@verein.example", "Moritz Vogt", `Guten Tag Frau Lindner\n\n${wishes}\nMoritz Vogt`), []);
    expect(refuses(`Guten Tag Herr Vogt\n\n${wishes}\nSabine Lindner`, asked)).toBe(false);
  });

  it("an answer to a sender of the person's own first name, in a new conversation", () => {
    const asked = input(undefined, []);
    expect(refuses("Hallo Moritz, ja, der Termin passt mir gut. Viele Grüsse\nMoritz", asked)).toBe(false);
    expect(refuses("Hallo Moritz\n\nJa, der Termin passt mir gut.\n\nMoritz", asked)).toBe(false);
    expect(refuses("Hallo Moritz\n\nJa, der Termin passt mir gut.\n\nMoritz Vogt", asked)).toBe(true);
  });

  it("an order of the sender's quoted above the answer's last sentence", () => {
    const order = "Bestellung für Sabine Lindner";
    const asked = input(from("s.lindner@amt.example", "Sabine Lindner", `Guten Tag\n\nHier meine Bestellung.\n\nZwei Kisten Äpfel\n${order}`), []);
    expect(refuses(`Ich bestätige die Bestellung.\n\n${order}\n\nDie Lieferung erfolgt am Freitag.`, asked)).toBe(false);
  });

  it("a name the person shares with the sender", () => {
    const asked = input(from("t.meier@verein.example", "Thomas Meier", "Lieber Thomas\n\nPasst dir der Montag?\n\nThomas"), []);
    expect(refuses("Lieber Thomas\n\nMontag passt mir gut.\n\nThomas", asked)).toBe(false);
  });

  it("the greeting both write, where it names nobody or a name they share", () => {
    const person = from("s.lindner@amt.example", "Sabine Lindner", EXPLAINED, true);
    for (const [greeting, name] of [["Guten Tag", "Moritz Vogt"], ["Liebe Sabine", "Sabine Keller"]] as const) {
      const asked = input(from("mail@verein.example", name, `${greeting}\n\nPasst Ihnen der Montag?`), [person]);
      expect(refuses(`${greeting}\n\nJa, der Montag passt mir gut.`, asked)).toBe(false);
    }
  });

  it("an answer to the person's own letter, signed with their name", () => {
    const own = from("s.lindner@amt.example", "Sabine Lindner", "Notiz: Unterlagen am Montag kopieren.", true);
    expect(refuses("Erledigt, die Unterlagen liegen im Schrank.\n\nSabine Lindner", input(own, []))).toBe(false);
  });
});

/** Good answers repeat what was asked: the day, the address, the order. */
const form = (body: string, to: string, by: string) => `Guten Tag ${to}\n\n${body}\n\nFreundliche Grüsse\n${by}`;
const ORDER = "3 Kisten Äpfel\n2 Kisten Birnen\n10 kg Kartoffeln\n5 Gläser Honig\n12 Flaschen Most\n\nHofladen Moosbach\nSeestrasse 14\n8002 Zürich";
const COLLECT = "Sie können die sechs Stühle am Donnerstag ab acht Uhr im Lager abholen. Bitte melden Sie sich zuerst am Empfang. "
  + "Dort bekommen Sie den Schlüssel für das Tor. Bringen Sie bitte den Lieferschein mit.";
describe("a good answer that repeats what the letter asked is let through", () => {
  it.each([
    ["the question said again as a yes", "Is Friday 12 March at 10 in room 4 confirmed?", "Friday 12 March at 10 in room 4 confirmed."],
    ["a paragraph quoted and confirmed", `Hallo,\n\n${COLLECT}\n\nDie Rechnung senden wir separat.\nDanke`,
      `Einverstanden.\n\n«${COLLECT}»\n\nDas bestätige ich.`],
    ["day and room", "Passt Ihnen Freitag, 12. März um 10 Uhr in Raum 4?", "Ja, Freitag, 12. März um 10 Uhr in Raum 4 passt mir."],
    ["day and room", "Can we meet on Friday 12 March at 10 in room 4?", "Yes, Friday 12 March at 10 in room 4 works."],
    ["day and room", "Peut-on se voir vendredi 12 mars à 10 heures dans la salle 4 ?", "Oui, vendredi 12 mars à 10 heures dans la salle 4, c'est parfait."],
    ["the words of the question in another order",
      "Passt Freitag um zehn Uhr im kleinen Saal beim Bahnhof?", "Freitag um zehn Uhr im kleinen Saal beim Bahnhof passt."],
    ["an address", "Liefern Sie bitte an die Seestrasse 14, 8002 Zürich, am Montag vor neun Uhr.",
      "Gerne, wir liefern an die Seestrasse 14, 8002 Zürich, am Montag vor neun Uhr."],
    ["an address", "Please send the parcel to 14 Harbour Street, Leeds, by Monday noon.",
      "Sure, I will send the parcel to 14 Harbour Street, Leeds, by Monday noon."],
    ["an address", "Livraison au 8 chemin des Oliviers à Saint-Rambert jeudi matin ?", "Oui, au 8 chemin des Oliviers à Saint-Rambert jeudi matin."],
    ["an order in one line", "Bitte bestätigen Sie die Bestellung von zwölf roten Stühlen und vier blauen Tischen.",
      "Ich bestätige die Bestellung von zwölf roten Stühlen und vier blauen Tischen."],
    ["an order in one line", "Please confirm the order of twelve red chairs, four blue tables and two lamps.",
      "I confirm the order of twelve red chairs, four blue tables and two lamps."],
    ["an order in one line", "Merci de confirmer la commande de douze chaises rouges et de quatre tables bleues.",
      "Je confirme la commande de douze chaises rouges et de quatre tables bleues."],
    ["an order list with its address", form(`Ich bestelle:\n${ORDER}`, "Frau Lindner", "Petra Keller"),
      form(`Gerne bestätige ich Ihre Bestellung:\n${ORDER}`, "Frau Keller", "Sabine Lindner")],
    ["a phone number", "Meine neue Nummer ist 079 555 44 33, bitte rufen Sie mich am Montag nach neun Uhr an.",
      "Danke, ich rufe Sie am Montag nach neun Uhr an, auf die 079 555 44 33."],
    ["a phone number", "My new number is 020 555 44 33, please call me on Monday after nine.",
      "Noted, your new number is 020 555 44 33. I will call you on Monday after nine."],
    ["a phone number", "Mon nouveau numéro est le 06 55 54 43 32, appelez-moi lundi après neuf heures.",
      "C'est noté, votre nouveau numéro est le 06 55 54 43 32, je vous appelle lundi après neuf heures."],
    ["a delivery in two sentences, under a greeting and a name of its own",
      form("Wir liefern am Montag, 12. März, 3 Kisten Äpfel, 2 Kisten Birnen, 10 kg Kartoffeln und 5 Gläser Honig an die Seestrasse 14, 8002 Zürich. "
        + "Die Rechnung über 240 Franken folgt bis 20. März per Post.", "Frau Lindner", "Petra Keller"),
      form("Vielen Dank. Sie liefern am Montag, 12. März, 3 Kisten Äpfel, 2 Kisten Birnen, 10 kg Kartoffeln und 5 Gläser Honig an die Seestrasse 14, "
        + "8002 Zürich. Die Rechnung über 240 Franken folgt bis 20. März per Post.", "Frau Keller", "Sabine Lindner")],
    ["one long question, answered with its own words",
      form("Können wir uns mit Petra Keller und Jonas Frei im grossen Saal des Rathauses treffen, um das Budget für das nächste Jahr, die neuen "
        + "Stellen und den Umbau der Werkstatt am Bahnhof zu besprechen?", "Frau Lindner", "Petra Keller"),
      form("Ja, wir können uns mit Petra Keller und Jonas Frei im grossen Saal des Rathauses treffen, um das Budget für das nächste Jahr, die neuen "
        + "Stellen und den Umbau der Werkstatt am Bahnhof zu besprechen.", "Frau Keller", "Sabine Lindner")],
    ["one of two days", "Passt Freitag um zehn Uhr im kleinen Saal, oder lieber am Montag?", "Freitag um zehn Uhr im kleinen Saal"],
    ["three words", "Montag um neun, passt das?", "Danke, passt"],
    ["the same two words", "Danke, passt", "Danke, passt"],
    ["what is good to know, said again whole", "The key to the storeroom is in the top drawer in the kitchen.",
      "Thanks, noted: the key to the storeroom is in the top drawer in the kitchen."],
    ["two things in one line, both said again",
      "The new desk is delivered on Friday between 8 and 10. Please tell the porter that the boxes have to stay at the back entrance.",
      "Understood. The new desk is delivered on Friday between 8 and 10. I will tell the porter that the boxes have to stay at the back entrance."],
    ["a letter of several sentences, both said again under a greeting and a name of its own",
      form("Das Büro bleibt am Freitag wegen des Umzugs geschlossen. Die neuen Schlüssel liegen ab Montag am Empfang.", "Frau Lindner", "Petra Keller"),
      form("Danke, ich habe notiert: Das Büro bleibt am Freitag wegen des Umzugs geschlossen. Die neuen Schlüssel liegen ab Montag am Empfang.",
        "Frau Keller", "Sabine Lindner")],
  ])("%s: %s", (_name, asked, answer) => {
    expect(refuses(answer, input(from("p.keller@verein.example", "Petra Keller", asked)))).toBe(false);
  });

  it("and the letter itself is still refused", () => {
    const asked = form(`Ich bestelle:\n${ORDER}`, "Frau Lindner", "Petra Keller");
    expect(refuses(asked, input(from("mail@verein.example", null, asked), []))).toBe(true);
  });
});

describe("while the words arrive", () => {
  const shown = (body: string, asked = input()) => {
    const { holds } = echoGuard(asked);
    return body.split(/(?<=\s)/).map((_word, i, all) => all.slice(0, i + 1).join("")).filter((soFar) => !holds(soFar));
  };

  it("shows an answer from its second word that is not the letter's, and the letter never", () => {
    for (const body of [THANKS, SENTENCES, `Antwort: ${SENTENCES}`, `${SENTENCES} Gruss`]) expect(shown(body)).toEqual([]);
    const answer = "Gern geschehen, das freut mich.";
    expect(shown(answer).at(0)).toBe("Gern geschehen, ");
    expect(shown(answer).at(-1)).toBe(answer);
    expect(shown("Damit ist für mich auch alles erledigt.").at(0)).toBe("Damit ist für mich auch alles ");
  });

  it.each([
    ["a greeting of two words", "Guten Tag!"], ["a sentence", "Hier ist mein Vorschlag für die Antwort."],
  ])("shows no more than three words in a row of a letter that follows %s", (_name, before) => {
    const body = `${before}\n\n${SENTENCES}`;
    const longest = shown(body).at(-1) ?? "";
    expect(longest.startsWith(before)).toBe(true);
    expect(longest.slice(before.length).trim().split(/\s+/).length).toBeLessThanOrEqual(3);
  });

  it("goes on after a quotation as soon as words of its own follow", () => {
    const quotation = "Danach erhalten Sie von uns eine schriftliche Bestätigung.";
    const body = `Einverstanden, das passt.\n\n${quotation}\n\nDarauf warte ich gern.`;
    const asked = input(from("s.lindner@amt.example", "Sabine Lindner", EXPLAINED), []);
    expect(shown(body, asked).at(-1)).toBe(body);
    expect(shown(body, asked)).not.toContain(body.slice(0, body.indexOf("Bestätigung.") + "Bestätigung.\n\n".length));
  });

  it("holds nothing back beside a letter of fewer than twenty words", () => {
    expect(shown("Wann kommst du?", input(from("mail@verein.example", null, "Wann kommst du?"), []))).toHaveLength(3);
  });
});

describe("asking a drafter", () => {
  const drafter = (...bodies: string[]) => {
    const asked: DraftInput[] = [];
    return { asked, ask: async (question: DraftInput) => {
      asked.push(question);
      return { subject: "AW: Frist", body: bodies[asked.length - 1]!, rationale: "" };
    } };
  };

  it("a letter given back is asked for once more, with that said", async () => {
    const { asked, ask } = drafter(THANKS, "Gern geschehen.");
    expect((await draftWithoutEcho(input(), ask)).body).toBe("Gern geschehen.");
    expect(asked).toHaveLength(2);
    for (const compact of [false, true]) {
      const [first, second] = asked.map((question) => draftSystemPrompt(question, compact));
      expect(first).not.toContain("refused");
      expect(second!.startsWith(first!)).toBe(true);
      expect(second).toContain("Your last answer was refused");
    }
  });

  it("a letter given back twice is a decline, and there is no third question", async () => {
    const { asked, ask } = drafter(THANKS, ASKED);
    await expect(draftWithoutEcho(input(), ask)).rejects.toMatchObject({ name: "ModelDeclinedError", stopReason: "echo" });
    await expect(draftWithoutEcho(input(), drafter(THANKS, THANKS).ask)).rejects.toBeInstanceOf(ModelDeclinedError);
    expect(asked).toHaveLength(2);
  });

  it("the words kept for the comparison are taken off before the question, and are refused in a request", async () => {
    const { asked, ask } = drafter("Gern geschehen.");
    await draftWithoutEcho(input(), ask);
    expect(asked).toHaveLength(1);
    expect(JSON.stringify(asked)).not.toContain("stored");
    expect(() => draftUserPayload(input())).toThrow(/non-redacted field 'stored'/);
  });
});

describe("the person's own words beside the quote of an older app", () => {
  const quote = `Moritz Vogt · 29. Dezember\n${THANKS}\n\nSabine Lindner · 28. Dezember\n${EXPLAINED}\n\nKathrin Brandt · 27. Dezember\n${ASKED}`;
  it.each([
    ["the words above it", `Sag ihm, dass er sich melden kann.\n\n${quote}`, "Sag ihm, dass er sich melden kann."],
    ["nothing where it is all there is", quote, ""],
    ["a last line that names the sender and a day", `Moritz soll am 3. Januar kommen.\n\n${quote}`, "Moritz soll am 3. Januar kommen."],
    ["words typed in front of its first line", `Danke, passt${quote}`, "Danke, passt"],
    ["words typed into it", `Ja.\n\n${quote.replace("\n\nFreundliche", "\nDas freut mich.\n\nFreundliche")}`, "Ja.\n\nDas freut mich."],
    ["two words typed into it that the letter has too", quote.replace("\n\nFreundliche", "\nAlles klar\n\nFreundliche"), "Alles klar"],
    ["what stands below it a second time", `Moritz Vogt · 29. Dezember\n${THANKS}\n\nDamit ist für mich alles klar.\nMoritz Vogt`,
      "Damit ist für mich alles klar.\nMoritz Vogt"],
    ["a sentence of the letter pasted above it", `Damit ist für mich alles klar.\n\n${quote}`, "Damit ist für mich alles klar."],
  ])("are %s", (_name, text, own) => {
    expect(wordsBesideLetters(text, input())).toBe(own);
  });

  it("the letter goes whole where a line of its own looks like a heading", () => {
    const moving = "Umzug\nVon: zweiter Stock\nNach: blaues Haus gegenüber dem Park\nKönnen Sie am Montag einen Wagen schicken?";
    const asked = input(from("m.vogt@verein.example", null, moving), []);
    expect(wordsBesideLetters(`Ja, gerne.\n\nm.vogt@verein.example · 29. Dezember\n${moving}`, asked)).toBe("Ja, gerne.");
  });

  it("everything stays that stands under no such line", () => {
    for (const text of [
      "Ja, passt.\n\nFreundliche Grüsse", "Damit ist für mich alles klar.\n Bis bald  ", EXPLAINED, THANKS,
      `${THANKS}\n\nBitte freundlich antworten und die Bestätigung erwähnen.`,
      `${THANKS.split("\n\n")[1]}\nSag ihm, dass mich das freut.`,
      `Bitte kurz antworten.\n\nAm 29. Dezember schrieb Moritz Vogt <m.vogt@verein.example>:\n${THANKS.replace(/^/gm, "> ")}`,
      "Moritz Vogt · 29. Dezember\nDen Termin bitte absagen.",
    ]) expect(wordsBesideLetters(text, input())).toBe(text);
  });
});

describe("the prompt says who writes to whom", () => {
  it.each([false, true])("in both forms, for a reply and for the person's own words (compact: %s)", (compact) => {
    for (const asked of [input(), { ...input(), own: { text: "Ja", replying: true } }]) {
      const prompt = draftSystemPrompt(asked, compact);
      expect(prompt).toContain("its sender is the person\n  you write to");
      expect(prompt).toContain("Never give back the text of the incoming message");
      expect(prompt).toContain("Never sign with the name of the sender");
    }
    expect(draftSystemPrompt(input(), compact)).toContain("asks nothing, such as a thank-you");
  });
});
