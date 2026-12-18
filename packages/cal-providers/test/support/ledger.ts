import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
/** A random namespace is durable before the first create. Paths never contain provider data. */
export class Ledger {
  private readonly file?: string;
  constructor(file?: string) {
    this.file = file;
  }
  private pending?: string;
  private remove?: (mark: string) => Promise<void>;
  async begin(remove: (mark: string) => Promise<void>) {
    this.remove = remove;
    if (this.file && existsSync(this.file)) {
      this.pending = readFileSync(this.file, "utf8");
      await this.finish();
    }
    const mark = Date.now() + "-" + randomUUID();
    if (this.file) {
      writeFileSync(this.file + ".tmp", mark, { mode: 0o600, flush: true });
      renameSync(this.file + ".tmp", this.file);
    }
    this.remove = remove;
    this.pending = mark;
    return mark;
  }
  get dirty() {
    return this.pending !== undefined;
  }
  async finish() {
    if (this.pending === undefined) return;
    if (!/^\d{13}-[a-f0-9-]{36}$/.test(this.pending) || !this.remove) throw Error("invalid ledger");
    // A failed recovery leaves its mark intact for inspection. Teardown cannot send it twice.
    const remove = this.remove;
    this.remove = undefined;
    await remove(this.pending);
    if (this.file) unlinkSync(this.file);
    this.pending = undefined;
  }
}
