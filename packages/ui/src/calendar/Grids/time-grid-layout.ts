/** The grid column of day `index` (from 0): column 1 is the gutter, and the days after a hinge start one later. */
export function dayColumn(index: number, crease = 0): number {
  return index + 2 + (crease > 0 && index >= crease ? 1 : 0);
}

/** Where a minute of the day stands on the hours, in px from the first hour drawn. */
export function minuteTop(minutes: number, firstHour: number, hourHeight: number): number {
  return ((minutes - firstHour * 60) * hourHeight) / 60;
}

/* Room for two lines of axis text, including the current time's padding. */
const AXIS_LABEL_CLEARANCE = 22;
const NEAR = 14;

/** Whether the hour's label would collide with the current time at this grid scale. */
export function hourGivesWay(hour: number, nowMinutes: number | null, hourHeight: number): boolean {
  if (nowMinutes === null) return false;
  const minutes = Math.abs(nowMinutes - hour * 60);
  return minutes < NEAR || (minutes * hourHeight) / 60 < AXIS_LABEL_CLEARANCE;
}
