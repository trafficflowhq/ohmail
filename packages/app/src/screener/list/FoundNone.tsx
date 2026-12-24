import { ListLine } from "@ohmail/ui/mail";
import { QuickNone } from "../../place-list/QuickFind.js";
import { useText } from "../../text/index.js";
import type { ScreenerSegment } from "../contract.js";
import type { ScreenedSearch } from "./Find.js";

const SECTION = { waiting: "segWaiting", screened: "segScreened", spam: "segSpam" } as const;

/** What the field says aloud: never that the Screener has nothing while another section does. */
export const saidMatches = ({ matched, beside }: ScreenedSearch) =>
  matched === 0 && beside.length > 0 ? null : matched;

/** Under a section's matches: the other sections the same words are found in, or that they are found in none. */
export function FoundNone({
  segment,
  found: { matched, beside },
  go,
}: {
  segment: ScreenerSegment;
  found: ScreenedSearch;
  go: (segment: ScreenerSegment) => void;
}) {
  const t = useText("screener");
  if (beside.length === 0) return <QuickNone place="screener" matched={matched} />;
  return (
    <>
      {matched === 0 ? <ListLine said>{t("searchNoneHere", { place: t(SECTION[segment]) })}</ListLine> : null}
      {beside.map((other) => (
        <ListLine
          key={other.segment}
          act={{
            quiet: true,
            label: t("searchBeside", { count: other.count, place: t(SECTION[other.segment]) }),
            onPress: () => go(other.segment),
          }}
        />
      ))}
    </>
  );
}
