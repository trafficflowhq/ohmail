import { ListLine } from "@ohmail/ui/mail";
import { QuickNone } from "../../place-list/QuickFind.js";
import { useText } from "../../text/index.js";
import type { ScreenerSegment } from "../contract.js";
import type { ScreenedSearch } from "./Find.js";

const SECTION = { waiting: "segWaiting", screened: "segScreened", spam: "segSpam" } as const;

/** True while senders may still wait past the page the device holds. */
const waitingIncomplete = ({ all: { waitingMore } }: ScreenedSearch) =>
  waitingMore.available || waitingMore.loading || waitingMore.failed;

/** What the field says aloud: never that the Screener has nothing while another section does, or a page is missing. */
export const saidMatches = (found: ScreenedSearch) =>
  found.matched === 0 && (found.beside.length > 0 || waitingIncomplete(found)) ? null : found.matched;

/** Under a section's matches: the other sections the same words are found in, or that they are found in none. */
export function FoundNone({
  segment,
  found,
  go,
}: {
  segment: ScreenerSegment;
  found: ScreenedSearch;
  go: (segment: ScreenerSegment) => void;
}) {
  const t = useText("screener");
  const { matched, beside } = found;
  const queueComplete = !waitingIncomplete(found);
  if (beside.length === 0 && queueComplete) return <QuickNone place="screener" matched={matched} />;
  const emptyHere = matched === 0 && (segment !== "waiting" || queueComplete);
  return (
    <>
      {emptyHere ? <ListLine said>{t("searchNoneHere", { place: t(SECTION[segment]) })}</ListLine> : null}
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
