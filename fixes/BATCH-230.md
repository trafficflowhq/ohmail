IDS: F-264

F-264 was reproduced from the worker scheduling path. The cause was the `busyAccounts` admission rule in `apps/worker/src/start/cycle.ts`, which held every mailbox of an account behind the slowest provider turn even though the database work could be ordered separately.

The fix widens the scope to the neighbouring worker binding and scheduler. Account-bound transaction calls now share a per-account promise mutex, while mailbox lanes no longer use the account as an admission key. Provider I/O can overlap, and each account's check-then-write transaction remains ordered. The worker regression coverage now exercises the changed scheduling expectations and the binding test is red without the mutex.

Red first: with the mutex removed, the new binding case observed two active transactions at once (`peak 2`); with the fix it observes `peak 1`.

The fix adds `apps/worker/src/start/bind.ts`, `apps/worker/src/start/cycle.ts`, and their neighbouring tests. No migration or table change was needed.

Independent check follow-up: the remaining strict visit-order assertion described the old one-account-at-a-time scheduler. It was red after the concurrency fix because a sibling can now finish provider work before the import's next visit. The test now asserts that both mailbox turns are observed and that the import still gets its next turn, while retaining the per-mailbox overlap safety checks. This keeps the intended provider concurrency without asserting an internal completion order.
