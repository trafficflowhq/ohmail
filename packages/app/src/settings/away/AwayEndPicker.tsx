import { dayEnd, dayValue, tomorrowNine } from "@ohmail/app-logic/text/format";
import { DatePicker } from "../../calendar/DatePicker.js";
import { useText } from "../../text/index.js";

/** The last day away: from tomorrow on, and through the end of the day picked. `zone`: the app's own where left out. */
export function AwayEndPicker({
  anchor,
  endsAt,
  zone,
  onPick,
  onClose,
}: {
  anchor: HTMLElement;
  endsAt: string | null;
  zone?: string;
  onPick: (endsAt: string) => void;
  onClose: () => void;
}) {
  const t = useText("away");
  const now = new Date();
  return (
    <DatePicker
      anchor={anchor}
      label={t("untilPick")}
      today={dayValue(now.toISOString(), zone)}
      min={dayValue(tomorrowNine(now, zone), zone)}
      value={endsAt === null ? null : dayValue(endsAt, zone)}
      onPick={(day) => {
        onClose();
        onPick(dayEnd(day, zone));
      }}
      onClose={onClose}
    />
  );
}
