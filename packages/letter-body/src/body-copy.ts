import { bodyCopy } from "./words";

/**
 * The English sentences — the FALLBACK, not the source: every string comes
 * from the `mailBody` namespace of `messages/<locale>.json`, and `COPY` is
 * the resolved view. Not the intl hook: this component renders BARE (no
 * provider) in a dozen unit tests, three of which import `COPY` to assert
 * on-screen text, and `useTranslations` throws without a provider. It stays
 * a table and stays the parity oracle: `test/locale-shim-parity.test.ts`
 * holds it against `en.json` key for key and text for text — deleting it
 * deletes the check.
 */
const EN = {
  blockedOne: "1 remote image blocked.",
  blockedMany: (n: number) => `${n} remote images blocked.`,
  pixelOne: "One of them is a tracking pixel.",
  pixelMany: (n: number) => `${n} of them are tracking pixels.`,
  pixelOnly: "A tracking pixel was blocked.",
  /**
   * SAID UNDER THE LOADED MODES, where the pictures are on screen and the beacons alone were
   * refused — the "images by default" world has no "N remote images blocked" sentence to hang
   * "one of them" off, so the refusal is stated whole. The singular reuses {@link pixelOnly}.
   */
  pixelsRefusedMany: (n: number) => `${n} tracking pixels were blocked.`,
  /**
   * THE CAPTIONS — what the reading stream's card head CALLS each of the three notices when it
   * carries the disclosure as a glyph instead of a bar (`BlockNotice`). Two words in the meta
   * line's voice, never a shortened sentence and never a colour that reads as an error; the whole
   * sentence above is the glyph's description and opens on hover, focus or a press. Which caption
   * a message gets is `NOTICE_CAPTION` in `BlockNotice.tsx`, and `test/tracking-notice.test.tsx`
   * holds every notice sentence in this table against that mapping and both catalogues.
   */
  pixelCaption: "Tracker blocked",
  imagesCaption: "Images blocked",
  sheetCaption: "Stylesheet blocked",
  show: "Show images",
  retryImages: "Retry images.",
  /** The dark-viewer toggle. Shown only in a dark theme; flips THIS message between the
   *  adapted (dark) rendering and its original light one, and the choice is remembered. */
  darkOriginal: "Original",
  darkAdapt: "Adapt to dark",
  darkOriginalTitle: "Show this message in its original colours",
  darkAdaptTitle: "Adapt this message to the dark theme",
  /**
   * THE WAY BACK TO THE SENDER'S OWN RENDERING: Mail that declares no canvas is set in the app's type over the
   * message's TEXT part, which draws no pictures at all. For most mail that is the better rendering and nothing is
   * lost — but "nothing is lost" is a claim about the AVERAGE message, and this control is what makes it safe to be
   * wrong about a particular one. A photograph a sender embedded, a table whose columns carry the meaning, a receipt
   * whose layout IS the information: one press and the message is drawn exactly as it was sent, in the frame, with
   * the sandbox and the image blocking unchanged. It replaces an earlier attempt that tried to be clever — messages
   * whose remote pictures the reader had consented to were kept in the frame automatically.
   */

  /**
   * That reverted the whole default on any account where remote images load by default, because consent is then true
   * from the first paint: measured on a live account, every message in a four-message thread came back framed. A
   * DECISION THE READER MAKES cannot be inferred from a setting they made once about something else.
   */
  design: "Show original",
  designTitle: "Show this message with the sender's own formatting",
  plain: "Show as text",
  plainTitle: "Show this message as text, in the app's own type",
  frameTitle: "Message content",
  unsupported: "You are reading this message's plain text.",
  /**
   * SAID AFTER the image sentence, never before it. The browser-level test of the blocking
   * bar reads the FIRST number in it and holds that against the number of remote images the
   * message names, so a stylesheet count in front would make the check measure the wrong
   * thing.
   */
  sheetOne: "A remote stylesheet was blocked, so this message may look plain.",
  sheetMany: (n: number) =>
    `${n} remote stylesheets were blocked, so this message may look plain.`,
  /** The size fallback. It states the reason, because a bare plain-text render reads as a bug. */
  oversize: "This message's design is too large to draw safely, so you are reading its plain text.",
  /** What a screen reader calls a picture the sender gave no alt text. */
  picture: "Picture",
  /**
   * THE ASK BEFORE A MARKED LINK OPENS, outside the letter: the web's page in a tab of its own
   * (`link-ask.ts`), the desktop's dialog (`apps/desktop/src/LinkAsk.tsx`). The host is where the
   * link goes, never the one its label names.
   */
  linkAskTitle: "Open this link?",
  linkAskElsewhere: "The text of this link names a different site.",
  linkAskHeading: (host: string) => `This link goes to ${host}`,
  linkAskGoes: (host: string) => `This link goes to ${host}.`,
  linkAskOpen: (host: string) => `Open ${host}`,
  linkAskCancel: "Cancel",
  linkAskStay: "To stay, close this tab.",
  linkAskGone: "That link is no longer waiting. Press it again.",
};

/**
 * The same table, resolved against the active catalogue.
 *
 * `EN` is the fallback and the parity oracle; this is what renders. See `liveCopy` in
 * `app/shell/locale.ts` for why the members are getters, and the note on `EN` for why the read is
 * not `useTranslations`.
 */
export const COPY: typeof EN = bodyCopy("mailBody", EN, {
  blockedMany: ["count"], pixelMany: ["count"], pixelsRefusedMany: ["count"], sheetMany: ["n"],
  linkAskHeading: ["host"], linkAskGoes: ["host"], linkAskOpen: ["host"],
});
