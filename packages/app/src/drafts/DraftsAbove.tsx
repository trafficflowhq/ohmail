/** What stands above Drafts' two columns: its model, for the list and the reading column alike. */
import { useContext, useMemo, createContext, type ReactNode } from "react";
import { DraftsModelContext, type DraftsModel } from "@ohmail/app-logic/drafts";

import { foldWords, quickTerms, useQuickState } from "@ohmail/app-logic/lists/quick-find";
import { FrameContext } from "../frame/commands.js";

export const DraftOpenedAtContext = createContext<string | undefined>(undefined);

export function DraftsAbove({
  model,
  openedAt,
  children,
}: {
  model: DraftsModel;
  openedAt?: string;
  children: ReactNode;
}) {
  const writing = useContext(FrameContext)?.api.route.place === "write";
  const { words } = useQuickState("drafts");
  const visible = useMemo(() => {
    const terms = quickTerms(words);
    if (writing || !terms.length) return model;
    const matches = (d: DraftsModel["drafts"][number]) => {
      const text = foldWords(
        [d.subject, d.body, ...[...d.to, ...d.cc, ...d.bcc].flatMap((p) => [p.name, p.address])].join(" "),
      );
      return terms.every((term) => text.includes(term));
    };
    return { ...model, drafts: model.drafts.filter(matches), scheduled: model.scheduled.filter(matches) };
  }, [model, words, writing]);
  return (
    <DraftsModelContext.Provider value={visible}>
      <DraftOpenedAtContext.Provider value={openedAt}>{children}</DraftOpenedAtContext.Provider>
    </DraftsModelContext.Provider>
  );
}
