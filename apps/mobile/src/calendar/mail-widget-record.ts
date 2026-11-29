import { cleanWidgetLine } from "../state/surface";

export interface MailWidgetRow {
  readonly id: string;
  readonly at: number;
  readonly squares: string;
  readonly details?: { readonly sender: string; readonly subject: string };
}

export interface MailWidgetRecord {
  readonly unread: number;
  readonly waiting: number;
  readonly later: number;
  readonly rows: readonly MailWidgetRow[];
  readonly answers: readonly MailWidgetRow[];
  readonly foot?: { readonly news: number; readonly receipts: number };
}

const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 9999;

export function widgetMailLine(value: unknown): string | null {
  return typeof value === "string" ? cleanWidgetLine(value) : null;
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function readRows(value: unknown): MailWidgetRow[] | undefined {
  if (!Array.isArray(value) || value.length > 5) return undefined;
  const rows: MailWidgetRow[] = [];
  for (const row of value) {
    if (!object(row) || !Object.keys(row).every((key) => ["id", "at", "squares", "details"].includes(key)) ||
        typeof row.id !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(row.id) ||
        typeof row.at !== "number" || !Number.isSafeInteger(row.at) || row.at < 0 || row.at > 8_640_000_000_000_000 ||
        typeof row.squares !== "string" || !/^[urs]{1,7}$/.test(row.squares)) return undefined;
    if (Object.hasOwn(row, "details")) {
      const details = row.details;
      if (!object(details) || Object.keys(details).length !== 2 || typeof details.sender !== "string" ||
          typeof details.subject !== "string" || widgetMailLine(details.sender) !== details.sender ||
          widgetMailLine(details.subject) !== details.subject) return undefined;
      rows.push({ at: row.at, squares: row.squares, id: row.id, details: { sender: details.sender, subject: details.subject } });
    } else rows.push({ at: row.at, squares: row.squares, id: row.id });
  }
  return rows;
}

export function readMailWidgetRecord(value: unknown): MailWidgetRecord | null {
  if (!object(value) || !Object.keys(value).every((key) => ["unread", "waiting", "later", "rows", "answers", "foot"].includes(key)) ||
      !count(value.unread) || !count(value.waiting) || !count(value.later)) return null;
  const rows = readRows(value.rows);
  const answers = readRows(value.answers);
  if (!rows || !answers || rows.length > value.unread || answers.length > value.later) return null;
  const foot = value.foot;
  if (Object.hasOwn(value, "foot")) {
    if (!object(foot) || Object.keys(foot).length !== 2 || !count(foot.news) || !count(foot.receipts)) return null;
    return { unread: value.unread, waiting: value.waiting, later: value.later, rows, answers,
      foot: { news: foot.news, receipts: foot.receipts } };
  }
  return { unread: value.unread, waiting: value.waiting, later: value.later, rows, answers };
}

export function isMailWidgetAction(value: unknown): value is string {
  return typeof value === "string" && /^(ohbox|screener|later|reads|receipts|[ra][0-4])$/.test(value);
}
