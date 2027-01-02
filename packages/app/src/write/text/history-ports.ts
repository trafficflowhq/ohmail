export type QuotedMessage = { id: string; text: string };

export interface QuotedHistoryControl {
  readonly messageId?: string;
  readonly load: () => Promise<readonly (QuotedMessage | string)[]>;
  readonly show: string;
  readonly hide: string;
  readonly edit: string;
  readonly restore: string;
  readonly unavailable: string;
}
