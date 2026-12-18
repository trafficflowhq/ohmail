import { sql } from "drizzle-orm";
import type { ConcurrentIndexSpec } from "./concurrent-index.js";

// A move follows closed admissions too. The open Inbox index misses those,
// and the foreign key on drafts has no supporting thread lookup.
export const THREAD_REPAIR_INDEXES: readonly ConcurrentIndexSpec[] = [
  {
    table: "folder_state",
    name: "folder_state_account_admission_thread_idx",
    ddl: sql`create index concurrently if not exists "folder_state_account_admission_thread_idx"
      on public.folder_state using btree ("account_id","admission_thread_id")
      where "admission_thread_id" is not null`,
  },
  {
    table: "drafts",
    name: "drafts_account_thread_idx",
    ddl: sql`create index concurrently if not exists "drafts_account_thread_idx"
      on public.drafts using btree ("account_id","thread_id")`,
  },
];
