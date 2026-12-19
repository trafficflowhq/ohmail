/**
 * One tick shares a failure limit across its claim queues. Finish committed work before
 * reporting the first fault to the clock, even when a later claim also fails.
 */
export class RosterClaimFailures {
  private readonly accounts = new Set<string>();
  private first?: { err: unknown };

  get exhausted(): boolean {
    return this.accounts.size >= 3;
  }

  has(accountId: string): boolean {
    return this.accounts.has(accountId);
  }

  record(err: unknown, accountId?: string): void {
    this.first ??= { err };
    if (accountId !== undefined) this.accounts.add(accountId);
  }

  rethrow(): void {
    if (this.first) throw this.first.err;
  }
}
