import type { EngineMessage } from "@ohmail/wire";
import { civilDay } from "@ohmail/app-logic/search/dates";
import { Button } from "@ohmail/ui/base";
import { useFrame } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";

export function OlderReceipts({ oldest }: { oldest: EngineMessage | undefined }) {
  const { host, commands } = useFrame();
  const t = useText("receipts");
  if (!oldest || host.features.places.search === NONE) return null;
  return (
    <div className="st-search-tail">
      <Button
        kind="quiet"
        size="s"
        icon="search"
        onPress={() => {
          const date = new Date(oldest.date ?? oldest.sortAt ?? oldest.arrivedAt ?? "");
          const words = { folder: oldest.folder };
          commands.go({
            place: "search",
            words: Number.isFinite(date.getTime())
              ? { ...words, until: civilDay(date), before: date.toISOString() }
              : words,
          });
        }}
      >
        {t("search.older")}
      </Button>
    </div>
  );
}
