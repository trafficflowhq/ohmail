/** What stands above Drafts' two columns: its model, for the list and the reading column alike. */
import { useContext, useMemo, createContext, type ReactNode } from "react";
import type { EmailAddress } from "@ohmail/wire";
import { DraftsModelContext, type DraftsModel } from "@ohmail/app-logic/drafts";

import { foldWords, quickTerms, useQuickState } from "@ohmail/app-logic/lists/quick-find";
import { FrameContext } from "../frame/commands.js";
import { useWritingIfMounted } from "../write/above.js";

export const DraftOpenedAtContext = createContext<string | undefined>(undefined);

/** Every term is somewhere in the letter's subject, its text, or the names and addresses it is for. */
export function draftMatches(
  terms: readonly string[],
  letter: { subject: string; body?: string | null; people: readonly EmailAddress[] },
): boolean {
  const text = foldWords(
    [letter.subject, letter.body, ...letter.people.flatMap((p) => [p.name, p.address])].join(" "),
  );
  return terms.every((term) => text.includes(term));
}

/** The field's words narrow both columns, beside an open editor too, where the editor's own draft stays. */
export function DraftsAbove({
  model,
  openedAt,
  children,
}: {
  model: DraftsModel;
  openedAt?: string;
  children: ReactNode;
}) {
  const { words } = useQuickState("drafts");
  const writing = useWritingIfMounted();
  const atWrite = useContext(FrameContext)?.api.route.place === "write";
  const editing = atWrite ? (writing?.plan.mutation.draftId ?? null) : null;
  const visible = useMemo(() => {
    const terms = quickTerms(words);
    if (!terms.length) return model;
    const matches = (d: DraftsModel["drafts"][number]) =>
      d.id === editing ||
      draftMatches(terms, { subject: d.subject, body: d.body, people: [...d.to, ...d.cc, ...d.bcc] });
    return { ...model, drafts: model.drafts.filter(matches), scheduled: model.scheduled.filter(matches) };
  }, [model, words, editing]);
  return (
    <DraftsModelContext.Provider value={visible}>
      <DraftOpenedAtContext.Provider value={openedAt}>{children}</DraftOpenedAtContext.Provider>
    </DraftsModelContext.Provider>
  );
}
