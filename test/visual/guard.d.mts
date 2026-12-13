export function inspectScreen(options?: {
  screen: string;
  emptyPath?: string;
  language?: string;
  surface: string;
}): { rule: string; element: string; detail: string }[];
export function settleScreen(): Promise<void>;
