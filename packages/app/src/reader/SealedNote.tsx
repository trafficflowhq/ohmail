import { TextNotKept } from "@ohmail/ui/mail";
import { useText } from "../text/index.js";
import type { ReaderFile, ReaderParts } from "./ports.js";
import "./column.css";

/** The part a letter closed with S/MIME or OpenPGP carries its words in, or announces them with. */
const SEALED = /^application\/(?:(?:x-)?pkcs7-mime|pgp-encrypted)(?:;|$)/iu;
const sealed = (file: ReaderFile): boolean => SEALED.test(file.mimeType);
/** The event of an invitation: it is shown under the text, so the letter is not without its words. */
const event = (file: ReaderFile): boolean => /^(?:text\/calendar|application\/ics)/iu.test(file.mimeType);

/** Whether a letter's text is here and holds nothing to read: no word, and no picture either. */
const wordless = (body: { readonly text: string; readonly html: string | null }): boolean =>
  body.text.trim() === "" &&
  (body.html === null ||
    (!/<img\b/iu.test(body.html) &&
      body.html.replace(/<(style|title|script)\b[\s\S]*?<\/\1>|<[^>]*>|&nbsp;/giu, "").trim() === ""));

/** What stands in the place of words that are locked in the letter's files: without it the letter looks empty. */
export function SealedNote(props: {
  messageId: string;
  body: { readonly text: string; readonly html: string | null };
  files: ReaderParts["files"];
}) {
  const tb = useText("body");
  const { files, body } = props;
  const list = files === "none" ? null : files.itemsOf(props.messageId, { includeInlineParts: true });
  if (list?.state !== "ready" || !list.items.some(sealed) || list.items.some(event)) return null;
  if (!wordless(body)) return null;
  return (
    <div className="rd-damaged">
      <TextNotKept kind="refused" warn={tb("sealed")} />
    </div>
  );
}
