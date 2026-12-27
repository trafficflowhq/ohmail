/** One list of test files, in two runs of vitest and one report; the rules are stated in `side-by-side.mjs`. */

export interface ReportRow { name: string; startTime: number; endTime: number; cost?: number }
export interface Report { testResults: ReportRow[]; success: boolean; startTime: number; [count: string]: unknown }
export function parted(files: readonly string[], root?: string): { beside: string[]; alone: string[] };
export function joined(first: Report | null, second: Report | null, wallMs: number, green?: boolean): Report;
export function workers(cores?: number): number;
