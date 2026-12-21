/**
 * The reader's door: the reading column a shell hands the frame, and what it takes. The letter's body is a second
 * entry (`@ohmail/app/reader/body`): this one never loads the renderer.
 */
export { PdfLookContext, type PdfLook, type PdfPage } from "./look/FilePreview.js";
export { readerEntry, readerEntryFrom } from "./entry.js";
/** The reading column's scrolling box under a root that holds the column: what a list's walk keeps in view. */
export { scrollerOf as readingScrollerIn } from "./read-dom.js";
export type {
  LetterControl,
  LetterNotice,
  LetterProps,
  HostLook,
  ReaderBody,
  ReaderFile,
  ReaderFileList,
  ReaderFiles,
  ReaderInvitationProps,
  ReaderParts,
  ReaderReply,
} from "./ports.js";
export type { PictureSeam } from "@ohmail/app-logic/reader";
export { ContactDetails, useOpenCard, type ContactScreeningProps } from "./contact/Contact.js";
/** A letter's own frame and its text, for a menu over it: Copy and Select all run as the copy keys run them. */
export {
  copyLetterSelection,
  LETTER_FRAME,
  letterHoldsSelection,
  selectWholeLetter,
} from "@ohmail/letter-body/letter-focus";

export { InvitationLetterCard, type InvitationLetterProps } from "./InvitationLetterCard.js";
export { calendarFileSeed, calendarFileDay } from "../frame/calendar-file.js";
export { useNewEvent } from "../calendar/use-new-event.js";
export { LinkedInvitation } from "./LinkedInvitation.js";
