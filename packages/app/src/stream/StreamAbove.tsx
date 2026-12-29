/**
 * WHAT STANDS ABOVE A STREAM PLACE'S COLUMNS (News, Receipts): the model, made once, for the list and the stream.
 */
import { StepPastSenderContext, nextOtherSender, type StepPastSender } from "@ohmail/app-logic/reading";
import { QuickCapture } from "../place-list/quick-return.js";
import {
  createContext,
  useRef,
  useCallback,
  useContext,
  useSyncExternalStore,
  useLayoutEffect,
  type ReactNode,
} from "react";
import { useStagedCursor, type StagedCursor } from "@ohmail/app-logic/ohbox";
import { StreamModelContext, useStream, type StreamInput, type StreamModel } from "@ohmail/app-logic/streams";
import { useFrame } from "../frame/commands.js";
import { NONE, type ReaderEntry } from "../host/index.js";
import { useCursorStaging, useStagedKeys } from "../ohbox/staging.js";

type StreamReply = ReturnType<NonNullable<ReaderEntry["useInlineReply"]>>;
export const StreamReplyContext = createContext<StreamReply>(null);
const noReply = (): null => null;

/** The stream's row shown ahead of what it opens (`keys.ts`): one for the list and the stream, above both. */
const StreamStagedContext = createContext<StagedCursor | undefined>(undefined);
export const useStreamStaged = (): StagedCursor | undefined => useContext(StreamStagedContext);

const NO_STAGE = () => () => {};

/** Only the old and new cursor rows see a change while the letter waits for the next paint. */
export function useStagedRow(
  id: string,
  open: boolean,
): { readonly selected: boolean; readonly press: (go: () => void) => void } {
  const staged = useStreamStaged();
  const ahead = useSyncExternalStore(staged?.subscribe ?? NO_STAGE, () => {
    const at = staged?.read() ?? null;
    return at === null ? null : at === id ? true : open ? false : null;
  });
  return { selected: ahead ?? open, press: (go) => (staged ? staged.stage(id, go) : go()) };
}

export function StreamState({ model, children }: { model: StreamModel; children: ReactNode }) {
  const capture = useRef<(() => void) | null>(null);
  const { host } = useFrame();
  const reader = host.features.reader;
  const useInlineReply = reader === NONE ? noReply : (reader.useInlineReply ?? noReply);
  const reply = useInlineReply(model.items);
  const pastSender: StepPastSender = (letter, open, scope) => {
    const index = model.items.findIndex((m) => m.id === letter.id);
    /* One letter moved: the row right below it follows, even from the same sender; a rule change walks past. */
    const next =
      scope === "letter"
        ? index >= 0
          ? model.items[index + 1]
          : undefined
        : nextOtherSender(model.items, index, letter.from.address);
    if (next) model.open(next.id);
    else open(null);
  };
  /* The page the stream stands in: its staging waits for this page's frames, and hears its keys. */
  const scroller = model.scroller;
  const page = useCallback(() => scroller?.ownerDocument ?? null, [scroller]);
  const staged = useStagedCursor(useCursorStaging(page));
  /* The staged row leaves the list before the paint that would open it: drop it, so nothing opens the missing item. */
  useLayoutEffect(() => {
    const at = staged.read();
    if (at !== null && !model.items.some((m) => m.id === at)) staged.drop();
  }, [staged, model.items]);
  useStagedKeys(staged, page);
  return (
    <StreamModelContext.Provider value={model}>
      <StreamStagedContext.Provider value={staged}>
        <StreamReplyContext.Provider value={reply}>
          <StepPastSenderContext.Provider value={pastSender}>
            <QuickCapture.Provider value={capture}>{children}</QuickCapture.Provider>
          </StepPastSenderContext.Provider>
        </StreamReplyContext.Provider>
      </StreamStagedContext.Provider>
    </StreamModelContext.Provider>
  );
}

export function StreamAbove({ input, children }: { input: StreamInput; children: ReactNode }) {
  const model = useStream(input);
  return <StreamState model={model}>{children}</StreamState>;
}
