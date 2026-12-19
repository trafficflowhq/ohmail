import type { RowPerson, SquareKind, SquaresRun } from "@ohmail/ui/mail";
import { dayValue, displayTime } from "@ohmail/app-logic/text/format";

type Chip = { label: string; title: string };
export interface RowDetails {
  mailbox?: Chip;
  senderCheck?: Chip;
  file?: string;
  tag?: { name: string; hue: number };
  people?: RowPerson[];
  peopleMore?: string;
  squares?: readonly SquareKind[];
  squaresLabel?: string;
  squaresBelow?: boolean;
  run?: SquaresRun;
  here?: number;
}

export interface SavedOhboxRow extends RowDetails {
  id: string;
  who: string;
  address?: string;
  at?: number;
  subject: string;
  preview: string;
  when: string;
  unread?: boolean;
  offset?: number;
}

export interface SavedOhbox {
  savedAt?: number;
  groups: { label: string; heading?: boolean; count?: string; hot?: boolean; rows: SavedOhboxRow[] }[];
  anchor: { id: string; offset: number };
  atTop?: true;
  jumpBack?: true;
  top?: number;
  bottom?: number;
}

const short = (text: unknown) => typeof text === "string" && text.length <= 320;
function validDetails(row: RowDetails): boolean {
  const { mailbox, senderCheck, people, tag, squares, run } = row;
  return (
    [mailbox, senderCheck].every(
      (chip) => chip === undefined || (short(chip?.label) && short(chip?.title)),
    ) &&
    [row.file, row.peopleMore, row.squaresLabel].every((text) => text === undefined || short(text)) &&
    (people === undefined ||
      (Array.isArray(people) &&
        people.length <= 2 &&
        people.every((person) => short(person?.name) && short(person?.address)))) &&
    (tag === undefined || (short(tag?.name) && Number.isFinite(tag.hue))) &&
    (row.squaresBelow === undefined || typeof row.squaresBelow === "boolean") &&
    (row.here === undefined || Number.isSafeInteger(row.here)) &&
    (squares === undefined ||
      (Array.isArray(squares) &&
        squares.length <= 4096 &&
        squares.every((k) => ["seen", "unseen", "own"].includes(k)))) &&
    (run === undefined ||
      (!!squares &&
        Number.isInteger(run?.from) &&
        Number.isInteger(run.to) &&
        run.from >= 0 &&
        run.to <= squares.length &&
        run.to > run.from &&
        Array.isArray(run.scale) &&
        run.scale.length <= squares.length &&
        run.scale.every(Number.isFinite)))
  );
}

/** Only the browser and the phone use this mirror format. */
export function acceptsSavedOhbox(value: unknown): value is SavedOhbox {
  if (!value || typeof value !== "object") return false;
  const v = value as SavedOhbox;
  if (
    (v.jumpBack !== undefined && v.jumpBack !== true) ||
    (v.atTop !== undefined && v.atTop !== true) ||
    (v.savedAt !== undefined &&
      (!Number.isFinite(v.savedAt) || !Number.isFinite(new Date(v.savedAt).getTime()))) ||
    !Array.isArray(v.groups) ||
    !v.groups.length ||
    v.groups.length > 3 ||
    typeof v.anchor?.id !== "string" ||
    !Number.isFinite(v.anchor.offset) ||
    [v.top, v.bottom].some((n) => n !== undefined && (!Number.isFinite(n) || n < 0))
  )
    return false;
  let count = 0;
  let found = false;
  for (const group of v.groups) {
    if (
      typeof group?.label !== "string" ||
      group.label.length > 100 ||
      (group.count !== undefined && !short(group.count)) ||
      (group.hot !== undefined && typeof group.hot !== "boolean") ||
      (group.heading !== undefined && typeof group.heading !== "boolean") ||
      !Array.isArray(group.rows) ||
      !group.rows.length ||
      (count += group.rows.length) > 40
    )
      return false;
    for (const row of group.rows) {
      if (
        !row ||
        !validDetails(row) ||
        typeof row.id !== "string" ||
        !row.id ||
        (row.offset !== undefined && !Number.isFinite(row.offset)) ||
        (row.at !== undefined &&
          (!Number.isFinite(row.at) || !Number.isFinite(new Date(row.at).getTime()))) ||
        (row.unread !== undefined && typeof row.unread !== "boolean") ||
        [row.who, row.subject, row.preview, row.when, row.address === undefined ? "" : row.address].some(
          (word) => typeof word !== "string" || word.length > 320,
        )
      )
        return false;
      if (row.id === v.anchor.id) found = true;
    }
  }
  return found;
}

/** Ohbox groups are by reading state, so crossing midnight changes stamps but never moves a row. */
export function refreshSavedDates(saved: SavedOhbox, now: Date): SavedOhbox {
  if (
    saved.savedAt === undefined ||
    dayValue(new Date(saved.savedAt).toISOString()) === dayValue(now.toISOString())
  )
    return saved;
  for (const group of saved.groups)
    for (const row of group.rows) {
      if (row.at !== undefined) row.when = displayTime({ date: new Date(row.at).toISOString() }, now);
    }
  return saved;
}
