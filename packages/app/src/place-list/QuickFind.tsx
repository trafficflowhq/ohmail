/**
 * A LIST'S OWN FIELD, in the list's head under its title: what is typed narrows the list at once, on the device.
 * Enter widens it in place (the rest of the mail under "Elsewhere"); Enter again, or the last line, opens Search with
 * the same words, and Search's way back returns here. `/` reaches the field where a list is open; Escape clears it,
 * and again gives the keys back to the list. The field never takes the keyboard by itself. A list that pages from the
 * server (Trash, a folder) asks its words of the whole list there too; a folder's field says the folder's own name.
 */
import { usePresentedMirror } from "@ohmail/app-logic/reading";
import { useActionIds } from "@ohmail/app-logic/action";
import { useContext, useEffect, useId, useReducer, useRef, useState, type KeyboardEvent } from "react";
import {
  useQuickStore,
  quickTerms,
  useFiltering,
  useQuickState,
  useQuickTyped,
  type QuickPlace,
} from "@ohmail/app-logic/lists/quick-find";
import { useDayClock } from "@ohmail/app-logic/session/day-clock";
import { activeFormatZone } from "@ohmail/app-logic/text";
import { displayTime } from "@ohmail/app-logic/text/format";
import type { EngineMessage } from "@ohmail/wire";
import { FindField, KeyHint } from "@ohmail/ui/base";
import { GroupHeading, ListLine, Row, Rows } from "@ohmail/ui/mail";
import { useQuickElsewhere } from "@ohmail/app-logic/lists/quick-elsewhere";
import { useQuickReturn } from "./quick-return.js";
import { FrameContext, useFrame } from "../frame/commands.js";
import { useText } from "../text/index.js";
import { usePlaceLabel } from "./own.js";
import "./quick-find.css";

/** The place whose field `/` reaches, and how. One list stands at a time. */
let reach: { place: QuickPlace; focus: () => void } | null = null;
/** Opened from a list's field: Search's way back names that list (by its own name, a folder's), and Escape there goes
 * straight back. */
let searchFrom: { place: QuickPlace; name?: string } | null = null;

/** `/` on a list: the caret in its field, its words selected. False where no list's field stands. */
export function focusQuickField(): boolean {
  if (reach === null) return false;
  reach.focus();
  return true;
}
/** The list Search was opened from by its field, while Search stands. */
export function quickSearchFrom(): QuickPlace | null {
  return searchFrom?.place ?? null;
}
/** That list's own name where it has one (a folder's), for Search's way back. */
export function quickSearchFromName(): string | undefined {
  return searchFrom?.name;
}
export function leftQuickSearch(): void {
  searchFrom = null;
}
/** Search, while it stands: the list its field opened it from, or null. Leaving Search forgets it. */
export function useQuickSearchFrom(): QuickPlace | null {
  const [from] = useState(quickSearchFrom);
  useEffect(() => leftQuickSearch, []);
  return from;
}

const SETTLE_MS = 400;

/** The list the field narrows: the nearest box around the head that holds the list's rows. */
function listAround(el: HTMLElement | null): HTMLElement | null {
  let at = el?.parentElement ?? null;
  while (at !== null && !at.querySelector(".oh-row[data-listing], [data-quick-rows]")) at = at.parentElement;
  return at;
}

/**
 * WHAT MATCHED, SOFTLY MARKED: the typed terms are marked where they stand in the rows, through the browser's own
 * highlights, so no row's drawing changes. Where the browser has none, nothing is marked.
 */
function useMarks(field: { readonly current: HTMLElement | null }, words: string) {
  useEffect(() => {
    const registry = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
    const Mark = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
    const root = listAround(field.current);
    const terms = quickTerms(words);
    if (!registry || !Mark || !root || terms.length === 0) return undefined;
    let frame = 0;
    const paint = () => {
      frame = 0;
      const ranges: Range[] = [];
      for (const row of root.querySelectorAll<HTMLElement>(".oh-row[data-listing], [data-quick-row]")) {
        const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          /* A dotted capital I lower cases to two code units; making it plain i first keeps offsets aligned. */
          const text = (node.nodeValue ?? "").replaceAll("\u0130", "i").toLowerCase();
          for (const term of terms) {
            for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + term.length)) {
              const range = row.ownerDocument.createRange();
              range.setStart(node, at);
              range.setEnd(node, at + term.length);
              ranges.push(range);
            }
          }
        }
      }
      registry.set("oh-quick", new Mark(...ranges));
    };
    paint();
    const watch = new MutationObserver(() => {
      if (frame === 0) frame = requestAnimationFrame(paint);
    });
    watch.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      watch.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
      registry.delete("oh-quick");
    };
  }, [field, words]);
}

/** The field shows each keystroke immediately. The list follows in a transition. */
function useQuickInput(place: QuickPlace, words: string, box: { readonly current: HTMLInputElement | null }) {
  const shown = useQuickTyped(place);
  const update = useQuickReturn(place, words, box);
  const [, redraw] = useReducer((version: number) => version + 1, 0);
  const change = (next: string) => {
    update(next);
    // Read the new value in this input event even if the store subscription is still starting.
    redraw();
  };
  return { shown, change };
}

/** `/` reaches this list's field while it stands. */
export function useQuickReach(place: QuickPlace, box: { readonly current: HTMLInputElement | null }) {
  useEffect(() => {
    const own = {
      place,
      focus: () => {
        box.current?.focus({ preventScroll: true });
        box.current?.select();
      },
    };
    reach = own;
    return () => {
      if (reach === own) reach = null;
    };
  }, [place, box]);
}

/** What a screen reader hears once typing settles: the count, or that nothing matches. */
function useQuickSaid(place: QuickPlace, matched: number | null, elsewhere: number, name?: string): string {
  const t = useText("quickFind");
  const { words, widened } = useQuickState(place);
  const typed = quickTerms(words).length > 0;
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (!typed || matched === null) {
      setSaid("");
      return undefined;
    }
    const timer = setTimeout(() => {
      const q = words.trim();
      if (matched === 0 && (!widened || elsewhere === 0)) setSaid(t(`none.${place}`, { q, name }));
      else if (widened) setSaid(t(`saidWide.${place}`, { count: matched, elsewhere, name }));
      else setSaid(t(`said.${place}`, { count: matched, name }));
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [typed, matched, widened, elsewhere, words, place, t, name]);
  return said;
}

/** A plain Down: a held key belongs to the browser or to the person's own keys, not to this field. */
const plainDown = (event: KeyboardEvent<HTMLInputElement>) =>
  event.key === "ArrowDown" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;

export function QuickFind({
  place,
  matched,
  phone,
  elsewhere,
  name,
}: {
  place: QuickPlace;
  /** The list's own name, where its field says it (a folder's). */
  name?: string;
  /** At a phone's width: the keyboard's search key, and no key glyph. */
  phone: boolean;
  /** The list's rows its words keep, for the sentence a screen reader hears; null where the list cannot count. */
  matched: number | null;
  elsewhere: number;
}) {
  const t = useText("quickFind");
  const frame = useContext(FrameContext)?.api;
  const { words, widened: listWidened } = useQuickState(place);
  const box = useRef<HTMLInputElement>(null);
  const { shown, change } = useQuickInput(place, words, box);
  const widened = listWidened && shown === words;
  const [focused, setFocused] = useState(false);
  const listId = useId();
  const typed = quickTerms(shown).length > 0;
  const { widenQuick } = useQuickStore();
  useQuickReach(place, box);
  useMarks(box, words);
  const said = useQuickSaid(place, matched, elsewhere, name);

  const openSearch = () => {
    searchFrom = { place, ...(name === undefined ? {} : { name }) };
    frame?.commands.go({ place: "search", open: null, words: { q: shown.trim() } });
  };
  const enter = () => {
    if (!typed) return;
    if (widened) openSearch();
    else {
      widenQuick(place);
      if (phone) box.current?.blur();
    }
  };
  const list = () => listAround(box.current);
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat) enter();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (shown !== "") change("");
      else {
        box.current?.blur();
        const root = list();
        (
          root?.querySelector<HTMLElement>(".oh-row-open:is([aria-current=true], [aria-pressed=true])") ??
          root?.querySelector<HTMLElement>(".oh-row-open") ??
          root
        )?.focus?.({
          preventScroll: true,
        });
      }
    } else if (plainDown(event)) {
      const first = list()?.querySelector<HTMLElement>(".oh-row-open, [data-quick-row] button");
      if (first) {
        event.preventDefault();
        event.stopPropagation();
        first.focus();
      }
    }
  };

  return (
    <div className="pl-quick" data-focused={focused ? "" : undefined}>
      <FindField
        ref={box}
        size={phone ? undefined : "m"}
        label={t(`label.${place}`, { name })}
        placeholder={t(`label.${place}`, { name })}
        value={shown}
        onChange={change}
        onKeyDown={keys}
        enterKeyHint="search"
        keyShortcuts="/"
        controls={typed ? listId : undefined}
        onFocusChange={setFocused}
        clear={{
          label: t("clear"),
          onPress: () => {
            change("");
            box.current?.focus();
          },
        }}
      />
      {typed ? (
        <button
          type="button"
          id={listId}
          className="oh-control pl-quick-on"
          aria-keyshortcuts="Enter"
          onMouseDown={(event) => event.preventDefault()}
          onClick={openSearch}
        >
          <span className="pl-quick-on-words">{widened ? t("filters") : t("all", { q: shown.trim() })}</span>
          {focused && !phone ? (
            <KeyHint shown unsaid>
              ↵
            </KeyHint>
          ) : null}
        </button>
      ) : null}
      <p className="pl-quick-said" aria-live="polite">
        {said}
      </p>
    </div>
  );
}

/**
 * The field and its two possible additions for an ordinary list column. `pending`: the list is still asking the
 * server for what its words find, so it says neither a count nor that nothing matches yet. `name`: the list's own.
 */
export function useListFind(
  place: QuickPlace,
  matched: number,
  phone: boolean,
  { name, pending = false }: { name?: string; pending?: boolean } = {},
) {
  const filtering = useFiltering(place);
  const rest = useQuickElsewhere(place);
  return {
    filtering,
    field: (
      <QuickFind
        place={place}
        matched={pending ? null : matched}
        phone={phone}
        elsewhere={rest.length}
        {...(name === undefined ? {} : { name })}
      />
    ),
    tail: filtering ? (
      <>
        {pending ? null : <QuickNone place={place} matched={matched} name={name} />}
        {rest.length ? <QuickElsewhere place={place} rest={rest} name={name} /> : null}
      </>
    ) : null,
  };
}

/** What the list says under its rows while words find nothing in it. */
export function QuickNone({
  place,
  matched,
  name,
}: {
  place: QuickPlace;
  matched: number;
  name?: string | undefined;
}) {
  const t = useText("quickFind");
  const { words } = useQuickState(place);
  if (matched > 0 || quickTerms(words).length === 0) return null;
  return <ListLine>{t(`none.${place}`, { q: words.trim(), name })}</ListLine>;
}

type ElsewhereProps = { place: QuickPlace; rest: readonly EngineMessage[]; name?: string | undefined };

/**
 * Under the list's own matches after Enter: the same words from the rest of the mail, newest first. Each row keeps its
 * date where every row has it, at line one's end, and says where it lives quietly, by the name.
 */
export function QuickElsewhere(props: ElsewhereProps) {
  const presented = usePresentedMirror();
  const { widened } = useQuickState(props.place);
  if (!widened || props.rest.length === 0) return null;
  return presented ? <ElsewhereWithAction {...props} /> : <ElsewhereRows {...props} />;
}

function ElsewhereWithAction(props: ElsewhereProps) {
  const inAction = useActionIds();
  return <ElsewhereRows {...props} inAction={inAction} />;
}

function ElsewhereRows({ place, rest, name, inAction }: ElsewhereProps & { inAction?: ReadonlySet<string> }) {
  const t = useText("quickFind");
  const { commands } = useFrame();
  const where = usePlaceLabel();
  const actionWord = useText("action")("title");
  const now = useDayClock(null, activeFormatZone());
  const { words } = useQuickState(place);
  const open = (m: EngineMessage) => {
    searchFrom = { place, ...(name === undefined ? {} : { name }) };
    commands.go({ place: "search", open: m.id, words: { q: words.trim() } }, { entered: true });
  };
  return (
    <div className="pl-quick-elsewhere" data-quick-rows="">
      <GroupHeading count={String(rest.length)}>{t("elsewhere")}</GroupHeading>
      <Rows listLabel={t("elsewhere")}>
        {rest.map((m) => (
          <div key={m.id} role="listitem" data-quick-row="">
            <Row
              who={m.from.name || m.from.address}
              people={[{ name: m.from.name || m.from.address, address: m.from.address }]}
              subject={m.subject}
              preview={m.snippet || undefined}
              when={displayTime(m, now) || undefined}
              where={inAction?.has(m.id) ? actionWord : where(m.folder) || undefined}
              whereByName
              unread={m.unread}
              onOpen={() => open(m)}
            />
          </div>
        ))}
      </Rows>
    </div>
  );
}
