import { arrivalMs } from "@ohmail/app-logic/streams";
import type { EngineMessage } from "@ohmail/wire";
import { civilDay } from "@ohmail/app-logic/search/dates";
import { useQuickState } from "@ohmail/app-logic/lists/quick-find";
import { Button } from "@ohmail/ui/base";
import { useFrame } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";

export function OlderReceipts({ oldest }: { oldest: EngineMessage | undefined }) {
  const { host, commands } = useFrame();
  const t = useText("receipts");
  // The list's own filter words, kept for the older search too. Always read, so the hook count never shifts.
  const filter = useQuickState("receipts").words.trim();
  if (!oldest || host.features.places.search === NONE) return null;
  return (
    <div className="st-search-tail">
      <Button
        kind="quiet"
        size="s"
        icon="search"
        onPress={() => {
          const date = new Date(arrivalMs(oldest) ?? Number.NaN);
          // A one-character term is skipped by the store, so it stays out; the folder alone is the base.
          const base = { folder: oldest.folder, ...(filter.length >= 2 ? { q: filter } : {}) };
          commands.go({
            place: "search",
            words: Number.isFinite(date.getTime())
              ? { ...base, until: civilDay(date), before: date.toISOString() }
              : base,
          });
        }}
      >
        {t("search.older")}
      </Button>
    </div>
  );
}
