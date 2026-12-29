/**
 * THE LIST'S HEAD: where you are, beside it the three sections with their counts, and under them the list's field, as
 * every list is headed. A count is said only once its list may be counted: Waiting once the queue has settled, the
 * other two once this copy has caught up. A Waiting count this device worked out alone says so where the count is.
 */
import { useContext, type ReactNode } from "react";
import type { ScreenerView } from "@ohmail/app-logic/screener";
import { Seg } from "@ohmail/ui/base";
import { ListHead } from "@ohmail/ui/mail";
import { FrameContext } from "../../frame/commands.js";
import { ProductSwitch } from "../../frame/ProductSwitch.js";
import { useText } from "../../text/index.js";
import { NONE } from "../../host/index.js";
import { useScreener, useScreenerBeside, type ScreenerSegment } from "../contract.js";

export function Head({
  view,
  go,
  spamCount,
  quick,
}: {
  view: ScreenerView;
  go: (segment: ScreenerSegment) => void;
  spamCount?: number;
  /** The list's own field, under the sections. */
  quick?: ReactNode;
}) {
  const t = useText("screener");
  /* The round switch leads the head on the dock, where a frame stands around the list. */
  const dock = useContext(FrameContext)?.api.plan.rail === "dock";
  const model = useScreener();
  const { facts, junk } = useScreenerBeside();
  const copied = model.queueSettled && !facts.owed && model.copyBehind !== true;
  const waiting = model.queueSettled && model.waitingCount > 0;
  /* A count this device worked out alone says where it comes from, even at zero; an unsettled queue says nothing. */
  const describeWaiting = model.queueSettled && (waiting || model.waitingSource === "device");
  const options = [
    {
      value: "waiting" as const,
      label: t("segWaiting"),
      count: model.queueSettled ? model.waitingCount : undefined,
      title: describeWaiting
        ? t(model.waitingSource === "device" ? "metaWaitingOnDevice" : "metaWaiting", {
            count: model.waitingCount,
          })
        : undefined,
    },
    {
      value: "screened" as const,
      label: t("segScreened"),
      count: copied ? model.screenedOut.length + (model.pendingCounts?.screened ?? 0) : undefined,
    },
    {
      value: "spam" as const,
      label: t("segSpam"),
      count:
        junk === NONE
          ? copied
            ? model.spam.length + (model.pendingCounts?.spam ?? 0)
            : undefined
          : spamCount,
    },
  ].map((option) => (option.count ? { ...option, ariaLabel: `${option.label} ${option.count}` } : option));
  return (
    <ListHead
      title={t("title")}
      hot={waiting}
      lead={dock ? <ProductSwitch kind="round" /> : undefined}
      sections={<Seg label={t("segAria")} options={options} value={view.segment} onChange={go} />}
      below={quick}
    />
  );
}
