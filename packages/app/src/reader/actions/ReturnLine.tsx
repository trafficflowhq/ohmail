/**
 * THE NEXT DATED ANSWER OF THE RESURFACE MENU: the day it books in words, the hour beside it. The word is read off the
 * booking on the reader's calendar, so it turns with midnight while the menu stands open and the booking stays.
 */
import { useEffect } from "react";
import { MenuItem } from "@ohmail/ui/base";
import { readerZone, returnDayIn, type ResurfaceHorizon } from "@ohmail/app-logic/reader";
import { useTodayFrom } from "@ohmail/app-logic/session/day-clock";
import { useText } from "../../text/index.js";

export function ReturnLine({
  horizon,
  now,
  timed,
  onPress,
  onPast,
}: {
  horizon: ResurfaceHorizon;
  /** The moment the menu's lines were worked out from. */
  now: Date;
  /** Whether an hour can be read; where none can, the line names none. */
  timed: boolean;
  onPress: () => void;
  /** The booked day is over: the lines are to be worked out from this moment. */
  onPast: (now: Date) => void;
}) {
  const t = useText("reader");
  const zone = readerZone();
  const day = returnDayIn(horizon.iso, useTodayFrom(now, zone), zone);
  const past = day === "otherDay";
  useEffect(() => {
    if (past) onPast(new Date());
  }, [past, onPast]);
  return (
    <MenuItem note={timed ? horizon.time : undefined} onPress={onPress}>
      {t(`resurface.${past ? "tomorrow" : day}`)}
    </MenuItem>
  );
}
