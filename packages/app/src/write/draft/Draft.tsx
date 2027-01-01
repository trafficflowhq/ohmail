/**
 * DRAFT REPLY: the kit's draft control at the reply's foot, its price said on it before the press where drafting is
 * charged. Its press opens the ways to draft, in the kit's menu: the draft first (the composition's `press`: one key per
 * press, a retry reuses it), then Use full conversation, which asks before it shares; its key drafts at once. While the reply holds the person's own words, and the host has a door for it, the control drafts from
 * them ("Draft from your text"); where it has none the word is not drawn and the plain control stands. An empty
 * balance the host knows of is said before the press. A draft that lands over typed words takes their place on
 * screen; the person's own text stays one tab away (the tabs over the text), kept by the composition (`own`) until
 * the reply is sent or discarded, whether the reply is closed and opened again or drafted again. A new letter keeps
 * both versions in its local recovery buffer.
 * Nothing is asked of a server before the press.
 */
import { useState, type ReactNode } from "react";
import { ariaShortcut, useModGlyph, useOptionalKeyBindings } from "@ohmail/app-logic/keys";
import { DRAFT_REPLY_KEY } from "../keys.js";
import { isRichEmpty, keepDeletedQuote, type RichValue } from "@ohmail/app-logic/writing/rich-text";
import { Button, Dialog, Menu, MenuItem } from "@ohmail/ui/base";
import { DraftControl, DraftTabs, GroupHeading } from "@ohmail/ui/mail";
import { useOptionalReport } from "../../frame/commands.js";
import { useText, type Text } from "../../text/index.js";
import { useWriteBeside, useWriting } from "../above.js";
import type { WriteOwnText } from "../ports.js";
import { draftSource } from "../text/own-words.js";

type Shown = "yours" | "draft";

/**
 * The person's own text and the draft beside it, as two tabs over the text, while their text holds words (a draft over
 * none has nothing to show beside it). A tab press puts that text in place; the text leaving keeps its latest words.
 */
function ownTabs<T extends Omit<WriteOwnText, "messageId">>(
  t: Text,
  texts: T | null,
  now: RichValue,
  put: (next: RichValue, versions: T) => void,
): ReactNode | undefined {
  if (texts === null || isRichEmpty(texts.yours)) return undefined;
  const show = (shown: Shown): void => {
    if (shown === texts.shown) return;
    const leaving = texts.shown;
    // One reply, one quote: deleted under the one text, it is deleted under the other.
    const next = keepDeletedQuote(now, texts[shown]);
    put(next, { ...texts, [leaving]: now, [shown]: next, shown });
  };
  return (
    <DraftTabs
      label={t("draft.tabs")}
      options={[
        { value: "yours", label: t("draft.yours") },
        { value: "draft", label: t("draft.draft") },
      ]}
      value={texts.shown}
      onChange={show}
    />
  );
}

export interface DraftOffer {
  /** The control for the foot's end. */
  readonly control: ReactNode;
  /** The drafter's sentence about this reply (a refusal, the balance), or null. */
  readonly notice: string | null;
  /** The two texts once a draft landed over typed words; undefined: none. */
  readonly tabs: ReactNode | undefined;
  /** A draft is being written for this reply. */
  readonly drafting: boolean;
  readonly preview?: string;
}

/** The control's press opens the ways to draft: the draft first, then the one that shares the whole conversation. */
function DraftWays(p: {
  readonly at: HTMLElement | null;
  readonly label: string;
  readonly full: string;
  readonly onClose: () => void;
  readonly onDraft: () => void;
  readonly onFull: () => void;
}) {
  if (p.at === null) return null;
  const take = (way: () => void) => () => {
    p.onClose();
    way();
  };
  return (
    <Menu open portal anchor={p.at} label={p.label} onClose={p.onClose} anchored up right>
      <MenuItem icon="spark" onPress={take(p.onDraft)}>
        {p.label}
      </MenuItem>
      <MenuItem icon="history" onPress={take(p.onFull)}>
        {p.full}
      </MenuItem>
    </Menu>
  );
}

/**
 * The reply's draft offer; null where the host hands no draft wire (nothing is drawn). A `small` reply keeps the same
 * word on it while the person writes: a longer one would take a line of its own in the foot and push the text up.
 */
export function useDraftOffer(
  messageId: string,
  forward: boolean,
  keysHere: boolean,
  small: boolean,
): DraftOffer | null {
  const t = useText("write");
  const mod = useModGlyph();
  const w = useWriting();
  const beside = useWriteBeside();
  const [sharing, setSharing] = useState(false);
  const [ways, setWays] = useState<HTMLElement | null>(null);
  const { control, noCredits } = w.draftReplyChrome;
  const here = control.messageId === messageId;
  const drafting = here && control.phase === "running";
  /* A draft for another letter is being written: this one waits, and says so. */
  const waiting = !here && control.phase === "running";
  const waitingWord = control.messageId === control.letterId ? t("draft.waitingLetter") : t("draft.waiting");
  /* The person's own text and the draft beside it, as the composition keeps them for this reply. */
  const texts = control.own.get(messageId) ?? null;
  const priced = beside.metered && noCredits !== true;
  const cost = priced ? t("draft.cost", { cost: control.cost }) : undefined;
  /* A draft on screen as it landed is drafted again from what it was made of; an edited one is the person's text. */
  const { made, words: madeOf, landed: untouched } = draftSource(texts, w.replyBody);
  const fromText = control.fromText;
  const ownWords = fromText !== "none" && madeOf.trim() !== "";
  const label = drafting
    ? t("draft.running")
    : waiting
      ? waitingWord
      : untouched
        ? t("draft.again")
        : ownWords
          ? t("draft.fromText")
          : t("draft.verb");
  const word = small && ownWords && label === t("draft.fromText") ? t("draft.verb") : label;
  const title =
    cost === undefined || waiting
      ? label
      : ownWords && !untouched
        ? t("draft.fromTextTitle", { cost: control.cost })
        : t("draft.title", { cost: control.cost });
  const offered = !forward && control.offered;
  const buy = (fullConversation?: boolean) => {
    if (ownWords) fromText(messageId, madeOf, made, fullConversation);
    else control.press(messageId, made, fullConversation);
  };
  const draft = () => buy();
  useOptionalKeyBindings(
    offered && keysHere
      ? [
          {
            chord: DRAFT_REPLY_KEY,
            group: "message",
            place: "composer",
            label: t("draft.verb"),
            inInput: true,
            inWriting: true,
            disabled: drafting || waiting,
            when: (event) => !event.repeat,
            run: draft,
          },
        ]
      : [],
  );
  if (forward) return null;
  const tabs = ownTabs(t, texts, w.replyBody, w.onReplyBody);
  if (!offered) {
    return tabs === undefined ? null : { control: null, notice: null, tabs, drafting: false };
  }
  return {
    control: (
      <>
        <DraftControl
          label={word}
          title={title}
          shortcut={keysHere ? ariaShortcut(DRAFT_REPLY_KEY, mod) : undefined}
          cost={cost}
          busy={drafting || waiting}
          disabled={waiting}
          menu={{ expanded: ways !== null }}
          onPress={setWays}
        />
        <DraftWays
          at={ways}
          label={label}
          full={t("draft.fullTitle")}
          onClose={() => setWays(null)}
          onDraft={draft}
          onFull={() => setSharing(true)}
        />
        <Dialog
          open={sharing}
          title={t("draft.fullTitle")}
          line={t("draft.fullDisclosure")}
          announceLine
          onClose={() => setSharing(false)}
          cancel={{ label: t("draft.fullCancel") }}
          keysOn="cancel"
          confirm={{
            label: t("draft.fullConfirm"),
            disabled: drafting || waiting,
            onPress: () => {
              setSharing(false);
              buy(true);
            },
          }}
        >
          {cost}
        </Dialog>
      </>
    ),
    notice:
      here && control.notice !== null ? control.notice : noCredits === true ? t("draft.noCredits") : null,
    tabs,
    drafting,
    preview: drafting ? control.preview : undefined,
  };
}

/**
 * A NEW LETTER's draft, made of the person's own words, the address it goes from and its subject: quiet ("Draft")
 * until words are written, and a press with none says so and asks nothing. Where the host has no door for drafting
 * from words, none is drawn, and none on a forward (as a reply offers none on one). The draft takes the letter's words;
 * the person's own stay one tab away, kept by the composition until the letter is sent or discarded.
 */
export function useLetterDraftOffer(): DraftOffer | null {
  const t = useText("write");
  const w = useWriting();
  const beside = useWriteBeside();
  const { control, noCredits } = w.draftReplyChrome;
  const { compose } = w;
  const id = control.letterId;
  const [asked, setAsked] = useState(false);
  const here = control.messageId === id;
  const drafting = here && control.phase === "running";
  const waiting = !here && control.phase === "running";
  const texts = compose.draftVersions ?? null;
  const body = { text: compose.body, html: compose.html, aiDraft: compose.aiDraft };
  const tabs = ownTabs(t, texts, body, (next, draftVersions) => {
    w.onComposeFields({
      ...compose,
      body: next.text,
      html: next.html,
      aiDraft: next.aiDraft ?? false,
      draftVersions,
    });
  });
  const { made, words: written, landed: untouched } = draftSource(texts, body);
  const words = written.trim() !== "";
  const letter = control.letter;
  const priced = beside.metered && noCredits !== true;
  if (compose.forwardOf) return null;
  if (!control.offered || letter === "none") {
    return tabs === undefined ? null : { control: null, notice: null, tabs, drafting: false };
  }
  const fromText = !drafting && !waiting && !untouched;
  const label = drafting
    ? t("draft.running")
    : waiting
      ? t("draft.waiting")
      : untouched
        ? t("draft.again")
        : t("draft.fromText");
  const cost = priced && words ? t("draft.cost", { cost: control.cost }) : undefined;
  const press = (): void => {
    if (!words) {
      setAsked(true);
      return;
    }
    setAsked(false);
    letter({ text: written, mailboxId: w.composeFrom.mailboxId, subject: compose.subject }, made);
  };
  const notice =
    here && control.notice !== null
      ? control.notice
      : noCredits === true
        ? t("draft.noCredits")
        : asked && !words
          ? t("draft.nothingYet")
          : null;
  return {
    control: (
      <DraftControl
        label={label}
        short={fromText ? t("draft.fromTextShort") : undefined}
        title={
          waiting || drafting
            ? label
            : !words
              ? t("draft.letterHint")
              : cost === undefined
                ? label
                : t("draft.fromTextTitle", { cost: control.cost })
        }
        cost={cost}
        idle={!words}
        busy={drafting || waiting}
        onPress={press}
      />
    ),
    notice,
    tabs,
    drafting,
    preview: drafting ? control.preview : undefined,
  };
}

/** A saved offer can fill the envelope as well as the text. It keeps the sender already chosen. */
export function OfferedLetterDraft({ locked, focus }: { locked: boolean; focus: () => void }) {
  const { offeredDraft, takeOfferedDraft } = useWriting();
  const report = useOptionalReport();
  const t = useText("compose");
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!offeredDraft || !takeOfferedDraft || dismissed === offeredDraft.id) return null;
  const hide = () => setDismissed(offeredDraft.id);
  const take = (said: boolean) => {
    hide();
    void takeOfferedDraft(offeredDraft.id);
    if (said) report?.(t("toastUseDraft"));
    requestAnimationFrame(focus);
  };
  return (
    <section aria-label={t("draftTag")}>
      <GroupHeading>{t("draftTag")}</GroupHeading>
      <p className="oh-text">{offeredDraft.body}</p>
      {offeredDraft.rationale ? <p className="oh-text">{offeredDraft.rationale}</p> : null}
      <div>
        <Button kind="ink" size="s" disabled={locked} onPress={() => take(true)}>
          {t("useDraft")}
        </Button>
        <Button kind="quiet" size="s" disabled={locked} onPress={() => take(false)}>
          {t("edit")}
        </Button>
        <Button
          kind="quiet"
          size="s"
          disabled={locked}
          onPress={() => {
            hide();
            report?.(t("toastDiscard"));
          }}
        >
          {t("discard")}
        </Button>
      </div>
    </section>
  );
}
