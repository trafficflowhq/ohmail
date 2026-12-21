import type { EngineAdapter } from "@ohmail/client-engine";

/** Each letter in these stores is its own conversation, including the matches beyond the page. */
export function withConversationCounts(adapter: EngineAdapter): EngineAdapter {
  const { searchServer } = adapter;
  if (!searchServer) return adapter;
  return {
    ...adapter,
    searchServer: (query, opts, init) =>
      searchServer(query, opts, init).then((answer) =>
        answer && opts.group === "conversation"
          ? { ...answer, grouped: "conversation" as const, conversations: answer.total }
          : answer,
      ),
  };
}
