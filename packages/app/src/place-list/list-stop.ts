/**
 * THE LIST's ONE TAB STOP: the key of the row that takes the keyboard from Tab, among the rows that are drawn. The
 * open row where one stands; where none does, the row that held the stop before as long as it is still drawn (a letter
 * that arrives on top does not take it away); else the first. null for an empty list.
 *
 * A LIST OF SEVERAL SECTIONS, each with a window of its own, stands in one {@link OneStop}: the sections name what they
 * draw, and one row of all of them is the stop. The others answer null.
 */
import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";

/** The key of the list's tab stop, over the keys of the drawn rows in their order; `at` is where a section stands. */
export function useListStop(
  keys: readonly string[],
  open: string | null,
  at?: RefObject<Element | null>,
): string | null {
  const scope = useContext(StopScope);
  const held = useRef<string | null>(null);
  const own = pick(keys, open, held.current);
  useEffect(() => {
    held.current = own;
  }, [own]);
  const [section] = useState<Section>(() => ({ keys, open, at }));
  useLayoutEffect(() => scope?.enter(section), [scope, section]);
  useLayoutEffect(() => {
    if (section.open === open && sameKeys(section.keys, keys)) return;
    section.keys = keys;
    section.open = open;
    scope?.choose();
  });
  const shared = useSyncExternalStore(
    scope?.subscribe ?? nothingToHear,
    () => scope?.stopOf(section) ?? null,
    () => null,
  );
  return scope === null ? own : shared;
}

/** One stop over every section inside it. */
export function OneStop({ children }: { children: ReactNode }) {
  const [scope] = useState(sharedStop);
  return createElement(StopScope.Provider, { value: scope }, children);
}

interface Section {
  keys: readonly string[];
  open: string | null;
  readonly at: RefObject<Element | null> | undefined;
}

type SharedStop = ReturnType<typeof sharedStop>;
const StopScope = createContext<SharedStop | null>(null);
const nothingToHear = () => () => {};

const sameKeys = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, i) => key === b[i]);

function pick(keys: readonly string[], open: string | null, held: string | null): string | null {
  if (open !== null && keys.includes(open)) return open;
  return held !== null && keys.includes(held) ? held : (keys[0] ?? null);
}

function sharedStop() {
  const sections = new Set<Section>();
  const listeners = new Set<() => void>();
  let stop: { readonly section: Section; readonly key: string } | null = null;
  /** The sections as they stand in the column, whichever was drawn first. */
  const inOrder = (): Section[] =>
    [...sections].sort((a, b) => {
      const [x, y] = [a.at?.current, b.at?.current];
      return x && y && x !== y && x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_PRECEDING ? 1 : -1;
    });
  const next = (): typeof stop => {
    const drawn = inOrder().filter((section) => section.keys.length > 0);
    // The same letter can stand in two sections: the one that has the stop keeps it.
    const opened = drawn.filter((section) => section.open !== null && section.keys.includes(section.open));
    const from = opened.find((section) => section === stop?.section) ?? opened[0];
    if (from !== undefined) return { section: from, key: from.open! };
    if (stop !== null && sections.has(stop.section) && stop.section.keys.includes(stop.key)) return stop;
    return drawn[0] === undefined ? null : { section: drawn[0], key: drawn[0].keys[0]! };
  };
  const choose = (): void => {
    const to = next();
    if (to?.section === stop?.section && to?.key === stop?.key) return;
    stop = to;
    for (const hear of listeners) hear();
  };
  return {
    choose,
    enter(section: Section): () => void {
      sections.add(section);
      choose();
      return () => {
        sections.delete(section);
        choose();
      };
    },
    subscribe(hear: () => void): () => void {
      listeners.add(hear);
      return () => void listeners.delete(hear);
    },
    stopOf: (section: Section): string | null => (stop?.section === section ? stop.key : null),
  };
}
