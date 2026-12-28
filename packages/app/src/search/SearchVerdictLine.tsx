/** THE LINES UNDER THE RESULTS: what was searched, each with its one press. */
import type { SearchListModel } from "@ohmail/app-logic/search";
import { ListLine } from "@ohmail/ui/mail";
import { useText } from "../text/index.js";
import type { SaidLine } from "./verdict-words.js";

export function SearchVerdictLine({ model, lines }: { model: SearchListModel; lines: readonly SaidLine[] }) {
  const t = useText("search");
  return (
    <>
      {/* The key names the press, not its reason: changing the text alone must not unplug the focused control.
          The archive retry and its wait share one line, so its useReplacementFocus can hand focus to the scroller. */}
      {lines.map((line) => (
        <ListLine
          key={line.again || line.searching ? "again" : line.further ? "further" : `say:${line.say}`}
          warn={line.warn}
          busy={line.busy}
          said={line.said || line.further}
          act={
            line.again
              ? { label: t("saidAgain"), quiet: !line.warn, onPress: model.retry }
              : line.further
                ? { label: t("saidBoundedFurther"), quiet: true, onPress: model.nearEnd }
                : undefined
          }
        >
          {line.say}
        </ListLine>
      ))}
    </>
  );
}
