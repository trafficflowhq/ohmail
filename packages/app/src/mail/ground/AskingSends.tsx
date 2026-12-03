"use client";

/**
 * THE LETTERS THAT ASK BEFORE THEY GO. A pressed send waits out its undo window on this device. Where the session
 * ended inside that window (a closed tab, a crash, a lid closed while timers stop) the letter is still on the
 * outbox at the next start. One pressed a few minutes ago goes then, as before. One pressed longer ago does not go
 * by itself: nobody expects a letter to leave hours after its Send (`SEND_ASKS_AFTER_MS`, the engine's `asks`).
 *
 * It is said in the frame's notice slot, calm, with "Show it": that opens the letters over the app, in the kit's
 * dialog with a list (`Dialog`, one `WaitRow` a letter, as the list of the changes that did not go through). Each
 * row says to whom and what it was, when Send was pressed and that nothing was sent, and its three answers: Send
 * (it goes now, once, under its key), Edit (taken back, its words in their editor again) and Discard (taken back,
 * its words gone with it). The answers are the composer's own (`sendAsking`, `editAsking`, `discardAsking`): this
 * piece decides nothing about a send.
 *
 * The pure half (`AskingSendsOf`) takes the rows and the answers; `AskingSends` binds them to the engine and the
 * composer, and is the list's ONE MOUNT, inside the composer's mount; the notice opens it through `useShowAsking()`.
 */
import { createContext, useContext, useState, type ReactNode } from "react";
import type { WaitingSend } from "@ohmail/client-engine";
import { Dialog, WaitRow } from "@ohmail/ui/base";
import { useEngine } from "@ohmail/app-logic/engine";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { useAskingSends } from "@ohmail/app-logic/writing/composer-lists";
import { useComposer } from "@ohmail/app-logic/writing/composer-record";
import type { FrameNotice } from "../../frame/index.js";
import { useText } from "../../text/index.js";
import { COMPOSER_WORDS } from "./writing-words.js";

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** To whom and what the letter was, from its own press. */
function aboutOf(t: Translate, send: WaitingSend): string {
  const first = send.mutation.to?.[0];
  const name = first ? first.name?.trim() || displayAddress(first.address) : null;
  const subject = send.mutation.subject?.trim() || null;
  if (name !== null && subject !== null) return t("asks.toAbout", { name, subject });
  if (name !== null) return t("asks.to", { name });
  return subject !== null ? t("asks.about", { subject }) : t("asks.unnamed");
}

/** The notice's sentence, and the list's title: how many letters ask. */
export const askingTitle = (t: Translate, count: number): string => t("asks.title", { count });

/** The notice while a letter asks, else null: calm, with the press that shows the letters. */
export function askingNotice(t: Translate, count: number, show: () => void): FrameNotice | null {
  return count === 0
    ? null
    : {
        kind: "notSent",
        id: "asks",
        title: askingTitle(t, count),
        line: t("asks.line", { count }),
        acts: [{ label: t("asks.show", { count }), onPress: show }],
      };
}

export interface AskingSendsProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly sends: readonly WaitingSend[];
  /** The moment of a press, as a sentence names it. */
  readonly when: (at: number) => string;
  readonly onSend: (send: WaitingSend) => void;
  readonly onEdit: (send: WaitingSend) => void;
  readonly onDiscard: (send: WaitingSend) => void;
}

/** The pure half: the letters and their answers in, the kit's dialog out. */
export function AskingSendsOf({ open, onClose, sends, when, onSend, onEdit, onDiscard }: AskingSendsProps) {
  const t = useText("write") as Translate;
  return (
    <Dialog
      open={open && sends.length > 0}
      onClose={onClose}
      title={askingTitle(t, sends.length)}
      list
      keysOn="cancel"
      cancel={{ label: t("asks.later") }}
    >
      {sends.map((send) => (
        <WaitRow
          key={send.id}
          what={t("asks.what")}
          about={aboutOf(t, send)}
          why={t("asks.why", { when: when(send.at) })}
          acts={[
            { label: t("asks.send"), onPress: () => onSend(send) },
            /* Edit leaves for the letter's editor, so the list closes behind it. */
            {
              label: t("asks.edit"),
              onPress: () => {
                onClose();
                onEdit(send);
              },
            },
            { label: t("asks.discard"), onPress: () => onDiscard(send) },
          ]}
        />
      ))}
    </Dialog>
  );
}

/** "Show it": opens the list. Null until the list's mount stands above. */
const ShowAskingContext = createContext<(() => void) | null>(null);

/** The notice of the letters that ask, for the ground's feed: null while none asks or no list is mounted above. */
export function useAskingNotice(): FrameNotice | null {
  const t = useText("write") as Translate;
  const show = useContext(ShowAskingContext);
  const sends = useAskingSends(useEngine());
  return show === null ? null : askingNotice(t, sends.length, show);
}

/** The list's one mount, over the engine the ground stands over and the one composer above it. */
export function AskingSends({ children }: { readonly children: ReactNode }) {
  const [listed, setListed] = useState(false);
  const show = useStableCallback(() => setListed(true));
  const sends = useAskingSends(useEngine());
  const { sendAsking, editAsking, discardAsking } = useComposer();
  /* The reader's clock, asked when a row is said and never held (`writing-words.ts`). */
  const when = (at: number): string => {
    const { zone, locale } = COMPOSER_WORDS.clock();
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: zone,
    }).format(new Date(at));
  };
  return (
    <ShowAskingContext.Provider value={show}>
      {children}
      <AskingSendsOf
        open={listed}
        onClose={() => setListed(false)}
        sends={sends}
        when={when}
        onSend={(send) => sendAsking(send.key)}
        onEdit={editAsking}
        onDiscard={discardAsking}
      />
    </ShowAskingContext.Provider>
  );
}
