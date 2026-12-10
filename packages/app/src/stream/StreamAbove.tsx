/**
 * WHAT STANDS ABOVE A STREAM PLACE'S COLUMNS (News, Receipts): the model, made once, for the list and the stream.
 */
import { StepPastSenderContext, nextOtherSender, type StepPastSender } from "@ohmail/app-logic/reading";
import { createContext, type ReactNode } from "react";
import { StreamModelContext, useStream, type StreamInput, type StreamModel } from "@ohmail/app-logic/streams";
import { useFrame } from "../frame/commands.js";
import { NONE, type ReaderEntry } from "../host/index.js";

type StreamReply = ReturnType<NonNullable<ReaderEntry["useInlineReply"]>>;
export const StreamReplyContext = createContext<StreamReply>(null);
const noReply = (): null => null;

export function StreamState({ model, children }: { model: StreamModel; children: ReactNode }) {
  const { host } = useFrame();
  const reader = host.features.reader;
  const useInlineReply = reader === NONE ? noReply : (reader.useInlineReply ?? noReply);
  const reply = useInlineReply(model.items);
  const pastSender: StepPastSender = (letter, open) => {
    const next = nextOtherSender(
      model.items,
      model.items.findIndex((m) => m.id === letter.id),
      letter.from.address,
    );
    if (next) model.open(next.id);
    else open(null);
  };
  return (
    <StreamModelContext.Provider value={model}>
      <StreamReplyContext.Provider value={reply}>
        <StepPastSenderContext.Provider value={pastSender}>{children}</StepPastSenderContext.Provider>
      </StreamReplyContext.Provider>
    </StreamModelContext.Provider>
  );
}

export function StreamAbove({ input, children }: { input: StreamInput; children: ReactNode }) {
  const model = useStream(input);
  return <StreamState model={model}>{children}</StreamState>;
}
