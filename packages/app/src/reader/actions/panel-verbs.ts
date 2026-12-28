import { type PanelVerb } from "@ohmail/ui/mail";
import type { IconName } from "@ohmail/ui/base";
import { ariaShortcut, chordKeys, useBinding, useModGlyph } from "@ohmail/app-logic/keys";
import { useText } from "../../text/index.js";
import { FORWARD_KEY, REPLY_KEY, type PanelMenu } from "../keys.js";
import { type Verbs } from "./use-verbs.js";
import { withAction } from "./action-verbs.js";
import { doneHint } from "./done-hint.js";

/** The room the panel stands in: the upright foldable and the phone keep some verbs behind More. */
export type PanelRoom = "desktop" | "fold" | "foldl" | "phone";

/**
 * A verb of the panel, and whether it stands behind More from the start in this room. Its press takes the element
 * pressed (the kit's K3): a menu it opens comes out of that control. Pressed from inside More, it takes More's button.
 */
export type Placed = PanelVerb & { behind?: boolean };
export interface ActionWords {
  readonly reply: string;
  readonly replyToNewest?: boolean;
  readonly replyAll: string;
  readonly forward: string;
  readonly later: string;
  readonly aside: string;
  readonly resurface: string;
  readonly tag: string;
  readonly move: string;
  readonly more: string;
  readonly delete: string;
  readonly draftReply: string;
}

export type OpenPanel = Exclude<PanelMenu, "screening"> | "tag" | "confirmDelete" | null;

/**
 * The panel's verbs in the design's order and the ranks they fold by: Reply, Forward and the read slot never fold;
 * of the others the highest folds first (Tag, Resurface, Park, Later, Reply all). Once nothing is left to fold, the
 * read slot gives up its word first, then Forward; on a foldable the read slot gives it up before
 * anything folds. On a phone and on the upright foldable Reply all and Tag stand behind More, and on a phone the
 * read slot too. Done leads on a resurfaced letter, with its filing verbs behind More on a phone.
 * Tag stands where the reader can assign or create one.
 */
export function panelVerbs(
  t: ReturnType<typeof useText>,
  words: ActionWords,
  ohbox: ReturnType<typeof useText>,
  verbs: Verbs,
  canTag: boolean,
  toggle: (which: Exclude<OpenPanel, null>) => (at: HTMLElement) => void,
  room: PanelRoom,
  hints: ReturnType<typeof usePanelHints>,
  conversation: boolean,
  screening?: {
    label: string;
    dialog?: PanelVerb["dialog"];
    onPress: (anchor: HTMLElement) => void;
    /** Where the sender's mail goes: the place's own control in the pill, its popover holding the four places. */
    place?: PlaceTrigger;
  },
  /* The picker that stands open now: its button says so, without a caret of its own. */
  menu?: OpenPanel,
): Placed[] {
  const picker = (which: "resurface" | "tag" | "move"): Pick<Placed, "menuOpen" | "onPress"> => ({
    menuOpen: menu === which,
    onPress: toggle(which),
  });
  const placed = basePanelVerbs(t, words, ohbox, verbs, canTag, picker, room, hints, conversation, screening);
  const pill = screening?.place
    ? placePill(placed, screening.place, t("verb.laterGroup"), verbs, toggle, hints, room)
    : placed;
  return verbs.action ? withAction(pill, verbs.action, room, hints) : pill;
}

/** The place trigger in the pill: the current place's sign, named for the sender and where their mail goes. */
export interface PlaceTrigger {
  readonly tooltip: string;
  readonly icon: IconName;
  readonly word: string;
  readonly name: string;
}

/**
 * THE PILL WITH THE PLACE: Reply · Forward · Mark unread · Later ▴ · the place ▴ · ⋯. Later ▴ holds Later, Park and
 * Resurface; Tag and Move stand behind ⋯; Screening is the place's own popover's last line.
 */
function placePill(
  placed: Placed[],
  place: PlaceTrigger,
  laterGroup: string,
  verbs: Verbs,
  toggle: (which: Exclude<OpenPanel, null>) => (at: HTMLElement) => void,
  hints: ReturnType<typeof usePanelHints>,
  room: PanelRoom,
): Placed[] {
  const filedHere =
    verbs.filed === "reply_later" || verbs.filed === "set_aside" || verbs.filed === "bubbled_up";
  const pill: Placed[] = [];
  for (const verb of placed) {
    if (verb.id === "screening" || verb.id === "aside" || verb.id === "resurface") continue;
    if (verb.id === "later") continue;
    if (verb.id === "read") pill.push({ ...verb, rank: 3, keepLabel: true, wordFirst: undefined });
    else if (verb.id === "reply_all") pill.push({ ...verb, keepLabel: true });
    else if (verb.id === "forward")
      pill.push({
        ...verb,
        rank: room === "phone" ? 0 : 2,
        keepLabel: room !== "phone",
        wordFirst: room === "phone" ? 3 : undefined,
      });
    else if (verb.id === "tag" || verb.id === "move") pill.push({ ...verb, behind: true });
    else pill.push(verb);
  }
  const verb = placed.find((item) => item.id === "later");
  if (verb)
    pill.push({
      ...verb,
      name: laterGroup,
      disabled: false,
      disabledHint: undefined,
      rank: 0,
      behind: false,
      ...hints.later,
      pressed: filedHere,
      circle: "outline",
      wordFirst: 2,
      opens: "menu",
      onPress: toggle("later"),
    });
  pill.push({
    id: "place",
    label: place.word,
    name: place.name,
    tooltip: place.tooltip,
    icon: place.icon,
    segment: "place",
    apart: true,
    rank: 0,
    circle: "fill",
    wordFirst: 1,
    ...hints.screening,
    opens: "menu",
    onPress: toggle("place"),
  });
  return pill;
}

function basePanelVerbs(
  t: ReturnType<typeof useText>,
  words: ActionWords,
  ohbox: ReturnType<typeof useText>,
  verbs: Verbs,
  canTag: boolean,
  picker: (which: "resurface" | "tag" | "move") => Pick<Placed, "menuOpen" | "onPress">,
  room: PanelRoom,
  hints: ReturnType<typeof usePanelHints>,
  conversation: boolean,
  screening?: { label: string; dialog?: PanelVerb["dialog"]; onPress: (anchor: HTMLElement) => void },
): Placed[] {
  const { act, done, filed } = verbs;
  const compact = room === "phone" || room === "fold";
  /* The three that file the letter are toggles: each says whether the letter is in its pile, as today's bar does. */
  const file = (id: "later" | "aside", icon: "later" | "parked", rank: number): Placed => ({
    id,
    label: words[id],
    icon,
    segment: "defer",
    rank,
    behind: done && room === "phone",
    pressed: filed === (id === "later" ? "reply_later" : "set_aside"),
    ...(verbs.pendingReplyCopy ? { disabled: true, disabledHint: t("replyCopyWaiting") } : hints[id]),
    onPress: () => act(id),
  });
  return [
    ...(done
      ? [
          {
            id: "done",
            label: ohbox("actionDone"),
            icon: "check" as const,
            kind: "ink" as const,
            rank: 0,
            ...doneHint(hints.actionDone),
            onPress: () => act("resurface_done"),
          },
        ]
      : []),
    {
      id: "reply",
      label: words.reply,
      name: words.replyToNewest ? t("verb.replyToLatest") : undefined,
      keepLabel: words.replyToNewest === true,
      wordOrder: 3,
      icon: "reply",
      kind: done ? undefined : "ink",
      rank: 0,
      ...hints.reply,
      onPress: () => act("reply"),
    },
    ...(verbs.replyAll
      ? [
          {
            id: "reply_all",
            label: words.replyAll,
            icon: "replyall" as const,
            rank: 1,
            behind: compact,
            ...hints.replyAll,
            onPress: () => act("reply_all"),
          },
        ]
      : []),
    {
      id: "forward",
      label: words.forward,
      icon: "forward",
      rank: 0,
      wordOrder: 2,
      ...hints.forward,
      onPress: (anchor) => act("forward", anchor),
    },
    file("later", "later", 2),
    file("aside", "parked", 3),
    {
      id: "resurface",
      label: words.resurface,
      icon: "resurface",
      segment: "defer",
      rank: 4,
      behind: done && room === "phone",
      pressed: filed === "bubbled_up",
      ...hints.resurface,
      ...picker("resurface"),
    },
    ...(canTag
      ? [
          {
            id: "tag",
            label: words.tag,
            icon: "tags" as const,
            apart: done,
            rank: 5,
            behind: compact,
            ...hints.tag,
            ...picker("tag"),
          },
        ]
      : []),
    ...(screening
      ? [
          {
            id: "screening",
            label: screening.label,
            icon: "screener" as const,
            segment: "file",
            rank: 6,
            behind: compact,
            ...hints.screening,
            dialog: screening.dialog,
            onPress: screening.onPress,
          },
        ]
      : []),
    ...(verbs.moves.length === 0 ? [] : [moveVerb(words.move, compact, hints.move, picker("move"))]),
    ...readVerb(t, verbs, room, hints.read, conversation),
  ];
}

export function usePanelHints(readSlot: Verbs["readSlot"], active: boolean, canAnswer: boolean) {
  const mod = useModGlyph();
  const reply = useBinding(REPLY_KEY);
  const replyAll = useBinding("shift+r");
  const forward = useBinding(FORWARD_KEY);
  const later = useBinding("a");
  const aside = useBinding("e");
  const resurface = useBinding("b");
  const tag = useBinding("t");
  const move = useBinding("m");
  const screening = useBinding("s");
  const read = useBinding(readSlot === "markRead" ? "shift+i" : "u");
  /* Action's own keys, where Action opened the letter: Done, To Ohbox, Not action. */
  const actionDone = useBinding("shift+i");
  const toOhbox = useBinding("o");
  const notAction = useBinding("n");
  const hint = (binding: typeof reply) =>
    !active || binding === null
      ? {}
      : {
          keyHint: chordKeys(binding.chord, mod).join(" "),
          shortcut: ariaShortcut(binding.chord, mod),
        };
  return {
    reply: canAnswer ? hint(reply) : {},
    replyAll: canAnswer ? hint(replyAll) : {},
    forward: canAnswer ? hint(forward) : {},
    later: hint(later),
    aside: hint(aside),
    resurface: hint(resurface),
    tag: hint(tag),
    move: hint(move),
    screening: hint(screening),
    read: hint(read),
    actionDone: hint(actionDone),
    toOhbox: hint(toOhbox),
    notAction: hint(notAction),
  };
}

function readVerb(
  t: ReturnType<typeof useText>,
  { readSlot, readCount, readInMenu, action, act }: Verbs,
  room: PanelRoom,
  hint: ReturnType<typeof usePanelHints>["read"],
  conversation: boolean,
): Placed[] {
  if (readSlot === null) return [];
  const menuOnly = action !== null && readSlot === "markRead";
  return [
    {
      id: "read",
      label: t(`verb.${readSlot}`),
      /* Over a conversation the press marks every unread letter of it. */
      name:
        readSlot === "markRead" && (readCount > 1 || (conversation && readCount > 0))
          ? t("verb.markReadCount", { count: readCount })
          : undefined,
      icon: readSlot === "markRead" ? "read" : "unread",
      apart: true,
      rank: 0,
      wordOrder: 1,
      wordFirst: room === "fold" || room === "foldl" ? 3 : undefined,
      behind: menuOnly || readInMenu || room === "phone",
      ...(menuOnly ? {} : hint),
      widest: t("verb.markUnread"),
      hotIcon: readSlot === "markRead",
      onPress: () => act("unread"),
    },
  ];
}

function moveVerb(
  label: string,
  compact: boolean,
  hint: ReturnType<typeof usePanelHints>["move"],
  picker: Pick<Placed, "menuOpen" | "onPress">,
): Placed {
  return {
    id: "move",
    label,
    icon: "move",
    segment: "file",
    rank: 7,
    behind: compact,
    ...hint,
    ...picker,
  };
}

export function actionWords(
  t: ReturnType<typeof useText>,
  tm: ReturnType<typeof useText>,
  replyToNewest?: boolean,
): ActionWords {
  const file = (id: "later" | "aside") => t(`verb.${id}`);
  return {
    get reply() {
      return t("verb.reply");
    },
    replyToNewest,
    get replyAll() {
      return tm("menuReplyAll");
    },
    get forward() {
      return tm("menuForward");
    },
    get later() {
      return file("later");
    },
    get aside() {
      return file("aside");
    },
    get resurface() {
      return t("verb.resurface");
    },
    get tag() {
      return t("verb.tag");
    },
    get move() {
      return t("verb.move");
    },
    get more() {
      return t("verb.more");
    },
    get delete() {
      return t("verb.delete");
    },
    get draftReply() {
      return t("verb.draftReply");
    },
  };
}
