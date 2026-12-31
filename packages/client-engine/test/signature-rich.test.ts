import { describe, it, expect } from "vitest";
import {
  SIG_FOLLOWING, effectiveSignature, effectiveSignatureHtml, signatureHtml, withSignature, withoutSignature,
  type SignatureState,
} from "../src/signature.js";

/**
 * ═══ A FORMATTED SIGNATURE, AND THE HALF A PLAINTEXT READER GETS (0.16, item 11) ═════════════
 *
 * The stored signature grew a SECOND half: `mailboxes.signature_html` is the markup the Settings
 * editor wrote, and `mailboxes.signature` is the text the SERVER derived from it. This file pins
 * the client half of that — which of the two halves each surface reads, and the one property the
 * whole change is worthless without: a mailbox that stores NO markup produces the same bytes it
 * produced before this existed.
 *
 * ── THE STATE MODEL DOES NOT MOVE, AND THAT IS THE DESIGN ────────────────────────────────────
 *
 * `effectiveSignature` still answers the TEXT and is untouched. The markup is a SECOND
 * derivation, {@link effectiveSignatureHtml}, and it answers markup only in the `following`
 * state — the one state in which the block is showing the mailbox's stored value. The moment
 * the reader types in the block their words are plain text (`edited` holds a string, as it
 * always has), so the markup is dropped and BOTH halves of the send carry what they typed.
 * That is what keeps the published sentence "what you see is what ships" true: before a
 * keystroke the block renders the markup and the markup ships; after one it renders their text
 * and their text ships. A third state where the block showed bold and the wire carried
 * something else is the state this split exists to make unrepresentable.
 */

const TEXT: Readonly<Record<string, string>> = {
  "mb-one": "Best regards\nAnna",
  "mb-two": "— Team Two",
};
const HTML: Readonly<Record<string, string>> = {
  "mb-one": "<p><strong>Best regards</strong><br>Anna</p>",
};

describe("effectiveSignatureHtml — the stored markup, and only while nothing was said", () => {
  it("answers the resolved mailbox's markup while following", () => {
    expect(effectiveSignatureHtml(SIG_FOLLOWING, HTML, "mb-one"))
      .toBe("<p><strong>Best regards</strong><br>Anna</p>");
  });

  it("answers null for a mailbox that stores text but no markup", () => {
    // `mb-two` HAS a signature — it just has no formatting in it. The text half carries it.
    expect(effectiveSignature(SIG_FOLLOWING, TEXT, "mb-two")).toBe("— Team Two");
    expect(effectiveSignatureHtml(SIG_FOLLOWING, HTML, "mb-two")).toBeNull();
  });

  it("answers null once the reader has EDITED the block — their plain words win both halves", () => {
    const edited: SignatureState = { kind: "edited", text: "my own sign-off" };
    expect(effectiveSignature(edited, TEXT, "mb-one")).toBe("my own sign-off");
    expect(effectiveSignatureHtml(edited, HTML, "mb-one")).toBeNull();
  });

  it("answers null for a struck block, and for a sender nothing can name", () => {
    expect(effectiveSignatureHtml({ kind: "removed" }, HTML, "mb-one")).toBeNull();
    expect(effectiveSignatureHtml(SIG_FOLLOWING, HTML, null)).toBeNull();
  });

  it("answers null for markup that is blank after trimming", () => {
    expect(effectiveSignatureHtml(SIG_FOLLOWING, { "mb-one": "   \n " }, "mb-one")).toBeNull();
  });
});

describe("withSignature — the markup half rides beside the derived text", () => {
  const rich = { body: "hello", html: "<p>hello</p>" } as const;
  const plain = { body: "hello" } as const;

  it("appends the STORED markup to html and the DERIVED text to body", () => {
    const out = withSignature({ ...rich }, "Best regards\nAnna", HTML["mb-one"]!);
    // The plain half is the text the server derived from that markup — what a client reading
    // only `text/plain` sees, and the same words.
    expect(out.body).toBe("hello\n\nBest regards\nAnna");
    expect(out.html).toBe("<p>hello</p><p><strong>Best regards</strong><br>Anna</p>");
  });

  it("a FORMATTED signature turns a plain body into markup — its words escaped, breaks and spaces kept", () => {
    // The block showed formatting, so the letter goes with it: the plain words become escaped
    // markup and the stored signature markup follows. The text half is unchanged.
    const out = withSignature({ body: "a <b>\n  c" }, "Best regards\nAnna", HTML["mb-one"]!);
    expect(out.body).toBe("a <b>\n  c\n\nBest regards\nAnna");
    expect(out.html).toBe(`${signatureHtml("a <b>\n  c")}${HTML["mb-one"]!}`);
  });

  it("a PLAIN signature leaves a plain mutation plain — no html half is minted", () => {
    // `html` absent is what makes the send a single `text/plain` part (`compose.ts`).
    const out = withSignature({ ...plain }, "Best regards\nAnna", null);
    expect(out.body).toBe("hello\n\nBest regards\nAnna");
    expect("html" in out).toBe(false);
  });

  /* `html: null` is an editor whose formatting was removed. Appending to it gave
     "null<p>…", and the server derives the plain text from the markup, so the words were lost. */
  it("html: null or empty with a formatted signature carries the body's words, never \"null\"", () => {
    for (const html of [null, ""]) {
      const out = withSignature({ body: "hello", html }, "Best regards\nAnna", HTML["mb-one"]!);
      expect(out.body).toBe("hello\n\nBest regards\nAnna");
      expect(out.html).toBe(`<p>hello</p>${HTML["mb-one"]!}`);
    }
    for (const html of [null, ""]) {
      expect(withSignature({ body: "hello", html }, "Best regards\nAnna", null).html).toBe(html);
    }
  });

  it("falls back to escaping the text when there is NO stored markup", () => {
    const out = withSignature({ ...rich }, "a <b> & c", null);
    expect(out.html).toBe(`<p>hello</p>${signatureHtml("a <b> & c")}`);
  });

  /**
   * THE REGRESSION GUARD, AND IT IS A BYTE COMPARE ON PURPOSE.
   *
   * Every mailbox on every account today stores text and no markup. The two-argument call is
   * what every caller that has not been taught the third argument still makes — the phone's two
   * send arms among them (`apps/mobile/src/state/live.ts`), which carry no `html` at all. If
   * this pair ever diverges, the change stopped being a feature and became a change to
   * everybody's mail.
   */
  it("is byte-identical to the two-argument call for a signature with no markup", () => {
    for (const sig of ["Best regards\nAnna", "  indented", "a\tb", '<img src=x onerror="x">']) {
      expect(JSON.stringify(withSignature({ ...rich }, sig, null)))
        .toBe(JSON.stringify(withSignature({ ...rich }, sig)));
      expect(JSON.stringify(withSignature({ ...plain }, sig, null)))
        .toBe(JSON.stringify(withSignature({ ...plain }, sig)));
    }
  });

  it("returns the mutation UNCHANGED when there is no block at all", () => {
    const m = { ...rich };
    expect(withSignature(m, null, HTML["mb-one"]!)).toBe(m);
  });
});

describe("withoutSignature — the press's tail taken off the row a refusal left", () => {
  const PLAIN_SIG = "Lena\nMakers Fest";
  const FORMATTED = "<p><strong>Lena</strong><br>Makers Fest</p>";

  it("gives a plain letter back, plain, after a plain signature", () => {
    const x = { body: "See you there." };
    expect(withoutSignature(withSignature({ ...x }, PLAIN_SIG), PLAIN_SIG)).toEqual(x);
  });

  it("gives a letter whose html was null back with its html null, after a plain signature", () => {
    const x = { body: "See you there.", html: null };
    expect(withoutSignature(withSignature({ ...x }, PLAIN_SIG), PLAIN_SIG)).toEqual(x);
  });

  it("gives a rich letter back, rich, after a plain signature", () => {
    // A rich letter carries markup of its own — html that is merely the escaped body carries none,
    // and that html answers the plain-letter path below.
    const x = { body: "See you there.", html: "<p><strong>See</strong> you there.</p>" };
    expect(withoutSignature(withSignature({ ...x }, PLAIN_SIG), PLAIN_SIG)).toEqual(x);
  });

  it("gives a rich letter back, rich, after a formatted signature", () => {
    const x = { body: "See you there.", html: "<p><strong>See</strong> you there.</p>" };
    expect(withoutSignature(withSignature({ ...x }, PLAIN_SIG, FORMATTED), PLAIN_SIG, FORMATTED)).toEqual(x);
  });

  it("gives a plain letter that only gained its html from a formatted signature back with html \"\"", () => {
    // The press minted the html from the escaped words; what stood before it — absent, null or "" —
    // cannot be known, and the honest answer is the plain one.
    const sealed = withSignature({ body: "See you there.", html: "" }, PLAIN_SIG, FORMATTED);
    expect(sealed.html).toBe(`${signatureHtml("See you there.")}${FORMATTED}`);
    expect(withoutSignature(sealed, PLAIN_SIG, FORMATTED)).toEqual({ body: "See you there.", html: "" });
  });

  it("gives null for words that only end with the signature on the same line", () => {
    expect(withoutSignature({ body: "See you there. Lena\nMakers Fest" }, PLAIN_SIG)).toBeNull();
  });

  it("gives null for html that changed on the way", () => {
    const sealed = withSignature({ body: "See you there.", html: "<p>See you there.</p>" }, PLAIN_SIG);
    expect(withoutSignature({ ...sealed, html: "<p>Other words</p>" }, PLAIN_SIG)).toBeNull();
  });

  it("gives null for no signature, and for words the press did not seal", () => {
    expect(withoutSignature({ body: "See you there." }, null)).toBeNull();
    expect(withoutSignature({ body: "See you there." }, PLAIN_SIG)).toBeNull();
  });
});

describe("a signature in a letter as the server keeps it", () => {
  const set = '<p style="margin:0">';
  it.each([
    ["words written plain", { body: "Hello.\nBest regards\nAnna", html: `${set}Hello.</p>${set}<strong>Best regards</strong><br>Anna</p>` }, { body: "Hello.", html: "" }],
    ["formatted words", { body: "Hello.\nBest regards\nAnna", html: `${set}<em>Hello.</em></p>${set}<strong>Best regards</strong><br>Anna</p>` }, { body: "Hello.", html: "<p><em>Hello.</em></p>" }],
    ["no words", { body: "Best regards\nAnna", html: `${set}</p>${set}<strong>Best regards</strong><br>Anna</p>` }, { body: "", html: "" }],
  ])("is taken off %s", (_, letter, bare) => {
    expect(withoutSignature(letter, TEXT["mb-one"]!, HTML["mb-one"])).toEqual(bare);
  });
  it("stays where the letter does not end with it", () => {
    const html = `${set}<strong>Best regards</strong><br>Anna</p>${set}PS. Tuesday.</p>`;
    expect(withoutSignature({ body: "Best regards\nAnna\nPS. Tuesday.", html }, TEXT["mb-one"]!, HTML["mb-one"])).toBeNull();
  });
});
