import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import suites from "./live-suites.json";
import base from "../../vitest.config";

/**
 * The run that dials a calendar provider. It is never the default run: the repository's own
 * configuration includes `*.test.ts` only and refuses every socket that leaves this machine, and
 * the files here are named `*.live.ts`.
 *
 *   npx vitest run --config packages/cal-providers/vitest.live.config.ts [a file]
 *
 * Select one OHCAL_PROFILE and give writers a private OHCAL_LEDGER_DIR. Suites run serially,
 * without unrelated service probes or the outgoing connection guard. A file that needs the calendar test accounts is handed their
 * place by whoever starts the run (`OHCAL_TEST_ACCOUNTS_FILE`) and reads it through
 * `test/support/calendar-test-accounts.ts` alone; it prints statuses and counts and nothing else.
 *
 * The bench's own two programs under `test/support` are named `*.live.ts` as well and are no test
 * files: they are run with node and take their verb as an argument.
 */
const EGRESS_GUARD = "./test/setup/no-external-network.ts";
const setupFiles = base.test?.setupFiles ?? [];

export default defineConfig({
  ...base,
  root: fileURLToPath(new URL("../..", import.meta.url)),
  test: {
    ...base.test,
    name: "cal-live",
    include: [...new Set(Object.values(suites).flat())].map(
      (name) => `packages/cal-providers/test/${name}.live.ts`,
    ),
    fileParallelism: false,
    globalSetup: [],
    silent: true,
    setupFiles: (Array.isArray(setupFiles) ? setupFiles : [setupFiles]).filter(
      (file) => file !== EGRESS_GUARD,
    ),
  },
});
