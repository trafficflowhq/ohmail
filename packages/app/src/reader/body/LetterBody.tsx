/**
 * THE LETTER'S BODY AS THE READER MOUNTS IT: the body package's renderer, in its sheet look, handed the app's scheme,
 * the session's scope for what it keeps, and its words in the person's language. Nothing of the letter is built or
 * changed here: the text and the markup are the engine's, the pictures' inputs the shell's.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useEngineOrNull } from "@ohmail/app-logic/engine";
import { LetterHistory } from "@ohmail/ui/mail";
import { MessageBody, previewBlockNotice } from "@ohmail/letter-body";
import { setBodyWords } from "@ohmail/letter-body/words";
import { useLocale, useText, useTextPending } from "../../text/index.js";
import type { LetterProps } from "../ports.js";

export function LetterBody(props: LetterProps) {
  const locale = useLocale();
  const mailBody = useText("mailBody");
  const bodyText = useText("bodyText");
  /* The body reads its sentences from a register at render: handed here, in render, before it draws. */
  setBodyWords({ locale, translatorOf: (namespace) => (namespace === "mailBody" ? mailBody : bodyText) });
  const { noticeOnly, html, onNotice, onBodyLayout } = props;
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const open = openedFor === props.messageId;
  /* The handle's press arrives as a click event, whose button gives the page — the shared code reads no document itself. */
  const showLetter = useCallback(
    (event?: { currentTarget: EventTarget | null }) => {
      const anchor = event?.currentTarget;
      const pressed = anchor instanceof Element ? anchor.ownerDocument.activeElement : null;
      if (
        pressed instanceof HTMLElement &&
        pressed.matches('button.oh-history-handle[aria-expanded="false"]')
      ) {
        const body = pressed.closest<HTMLElement>("[data-read-body]");
        if (body) returnFocus.current = { body, messageId: props.messageId };
      }
      setOpenedFor(props.messageId);
    },
    [props.messageId],
  );
  const hideRef = useRef<HTMLButtonElement | null>(null);
  const returnFocus = useRef<{ body: HTMLElement; messageId: string } | null>(null);
  /* Closing takes the button away; if the press came from it, the new collapsed handle takes focus back. */
  const hideLetter = useCallback(() => {
    const button = hideRef.current;
    const body = button?.closest<HTMLElement>("[data-read-body]");
    if (button && body && button === button.ownerDocument.activeElement) {
      returnFocus.current = { body, messageId: props.messageId };
    }
    setOpenedFor(null);
  }, [props.messageId]);
  useLayoutEffect(() => {
    const request = returnFocus.current;
    if (!request) return;
    returnFocus.current = null;
    const { body } = request;
    if (request.messageId !== props.messageId || !body.isConnected) return;
    if (body.ownerDocument.activeElement !== body.ownerDocument.body) return;
    const hide = hideRef.current;
    if (hide && body.contains(hide)) {
      hide.focus({ preventScroll: true });
      return;
    }
    body
      .querySelector<HTMLElement>('button.oh-history-handle[aria-expanded="false"]')
      ?.focus({ preventScroll: true });
  });
  if (noticeOnly)
    return <PreviewNotice messageId={props.messageId} html={html} onNotice={onNotice} locale={locale} />;
  return (
    <>
      <MessageBody
        key={open ? "letter" : "note"}
        {...props}
        look={onBodyLayout ? "reader" : "sheet"}
        envelope={onBodyLayout ? (open ? "letter" : "note") : undefined}
        onOpenEnvelope={showLetter}
        fitDesign
      />
      {open && <LetterHistory open label={bodyText("hide")} onPress={hideLetter} buttonRef={hideRef} />}
    </>
  );
}

function PreviewNotice({
  messageId,
  html,
  onNotice,
  locale,
}: Pick<LetterProps, "messageId" | "html" | "onNotice"> & { locale: string }) {
  const engine = useEngineOrNull();
  const wordsPending = useTextPending();
  /* While the catalogue is on its way the notice is read uncached, so its fallback copy is never kept; the flag is a
     dependency so the notice is read again when the catalogue lands. */
  const notice = useMemo(
    () =>
      html
        ? previewBlockNotice(
            html,
            !wordsPending && engine && messageId ? { engine, messageId, locale } : undefined,
          )
        : null,
    [engine, html, messageId, locale, wordsPending],
  );
  useEffect(() => onNotice(notice), [onNotice, notice]);
  return null;
}
