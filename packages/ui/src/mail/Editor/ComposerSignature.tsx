import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { Button } from "../../base/index.js";

/** The mailbox's signature under a letter's text, as its composer is handed it. */
export interface ComposerSignatureModel {
  label: string;
  text: string;
  onChange?: (text: string) => void;
  /**
   * The field was left, with the words it then holds: said apart from `onChange`, so what holds the letter can
   * tell a leave from a keystroke (a field written down to nothing goes when it is left, not while it is typed in).
   */
  onLeave?: (text: string) => void;
  /** The letter is held by an earlier send: the signature is words alone, as while it goes. */
  locked?: boolean;
  /**
   * The signature as the letter will carry it, its formatting drawn: it stands in the field's place and takes no
   * keys, so nothing of it is lost by typing. The app draws it; the kit reads no markup.
   */
  formatted?: ReactNode;
  /**
   * Beside a formatted signature: the one way to the plain field. `word` says what the press does; `label` names
   * it whole where the word does not say what the press costs. The app answers by handing no `formatted`: the
   * field that press brings takes the keys. An app that draws the formatted signature again first (it asks
   * before the formatting goes) puts the keys where its own answer leaves them.
   */
  asText?: { word: string; label?: string; onPress?: () => void };
  remove?: { label: string; onPress?: () => void };
  /**
   * Folded to one quiet line under the text: its name, its first words, and the word that opens it in place
   * (`edit`). Open, it is written over as before, and the line carries the way back (`done`) and the way off.
   * Left out: it stands open under the text.
   */
  fold?: {
    open: boolean;
    edit: string;
    done: string;
    /** The opening press named whole, where a reader hears it apart from its line ("Edit signature"). */
    editName?: string;
    onToggle?: () => void;
  };
}

/**
 * The signature's line under the text: its name and, while it is folded, its first words and the word that opens it.
 * Open, the line keeps the name, the way back and the way off; the signature itself stands over it.
 */
export function SignatureLine({ signature, going }: { signature: ComposerSignatureModel; going?: boolean }) {
  const fold = signature.fold!;
  const fixed = going || signature.locked;
  const words = signature.text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" · ");
  return (
    <span className="oh-composer-sigline" data-open={fold.open ? "" : undefined}>
      <b className="oh-composer-signame">{signature.label}</b>
      {fold.open ? null : <span className="oh-composer-sigwords">{words}</span>}
      {fixed ? null : (
        <button
          type="button"
          className="oh-control oh-composer-word"
          aria-expanded={fold.open}
          aria-label={fold.open ? undefined : fold.editName}
          onMouseDown={(event) => event.preventDefault()}
          onClick={fold.onToggle}
        >
          {fold.open ? fold.done : fold.edit}
        </button>
      )}
      {fold.open && signature.remove && !fixed ? (
        <button type="button" className="oh-control oh-composer-word" onClick={signature.remove.onPress}>
          {signature.remove.label}
        </button>
      ) : null}
    </span>
  );
}

/**
 * The signature under the text: words a person can change in place, and the way to take it off. Its words are
 * handed over while they are typed, so a send from inside the field carries what is on the screen. While the
 * letter goes it is words alone. A formatted signature is drawn as it will be sent and is no field: the way to
 * its words is a press of its own.
 */
export function ComposerSignature({
  signature,
  going,
}: {
  signature: ComposerSignatureModel;
  going?: boolean;
}) {
  const fixed = going || signature.locked;
  const { formatted, asText, remove } = signature;
  /* "Edit as text" was pressed: the press takes its own button away, so the field it opens takes the keys. */
  const opened = useRef(false);
  /* The press is answered by the field or not at all: where the formatted signature is drawn again after it (an
     app that asks first, and is told no), the press is forgotten, and a field that comes later takes no keys. */
  useLayoutEffect(() => {
    if (formatted !== undefined) opened.current = false;
  });
  /* A letter on its way, or held by an earlier send, keeps its signature: the way to take it off is not offered. */
  /* Under a fold the way off stands in the signature's line, as a word. */
  const off =
    remove && !fixed && !signature.fold ? (
      <Button kind="quiet" size="s" icon="x" label={remove.label} onPress={remove.onPress} />
    ) : null;
  if (formatted !== undefined) {
    return (
      <div className="oh-composer-signature" data-formatted="">
        <div className="oh-composer-signed" role="group" aria-label={signature.label}>
          {formatted}
        </div>
        <span className="oh-composer-signacts">
          {asText && !fixed ? (
            <Button
              kind="quiet"
              size="s"
              label={asText.label}
              onPress={() => {
                opened.current = true;
                asText.onPress?.();
              }}
            >
              {asText.word}
            </Button>
          ) : null}
          {off}
        </span>
      </div>
    );
  }
  return (
    <div className="oh-composer-signature">
      {fixed ? (
        <span className="oh-composer-signed">{signature.text}</span>
      ) : (
        <SignatureField signature={signature} opened={opened} />
      )}
      {off}
    </div>
  );
}

function SignatureField({
  signature,
  opened,
}: {
  signature: ComposerSignatureModel;
  /** Whether the press that opens the plain field brought it here: then the keys are its own, once. */
  opened: RefObject<boolean>;
}) {
  const field = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el || !opened.current) return;
    opened.current = false;
    el.focus();
    /* The caret after the words, where a person goes on writing. */
    const caret = el.ownerDocument.getSelection();
    caret?.selectAllChildren(el);
    caret?.collapseToEnd();
  }, [opened]);
  /* The field's words are its own while it is typed in. It is drawn once with the words it starts with, and
     written again only where it holds other words than it is handed: the caret stays where the person types. */
  const [first] = useState(signature.text);
  useLayoutEffect(() => {
    const el = field.current;
    if (el && el.textContent !== signature.text) el.textContent = signature.text;
  }, [signature.text]);
  const report = (event: SyntheticEvent<HTMLSpanElement>) =>
    signature.onChange?.(event.currentTarget.textContent ?? "");
  return (
    <span
      ref={field}
      className="oh-composer-signed"
      role="textbox"
      aria-multiline="true"
      aria-label={signature.label}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      spellCheck={false}
      onInput={report}
      onBlur={(event) => {
        report(event);
        signature.onLeave?.(event.currentTarget.textContent ?? "");
      }}
    >
      {first}
    </span>
  );
}
