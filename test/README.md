# Tests

The suite for the code in this repository. This directory holds the tests that span packages; each
app and package keeps its own beside its source, in its `test/` directory.

    npx vitest run                                    # the default configuration, vitest.config.ts
    npx vitest run --config test/vitest.sqlite.config.ts   # the same services over the device's SQLite store

Files ending in `.pg.test.ts` need a Postgres database of their own. Start the one in the root
`docker-compose.yml` (`docker compose up -d db`), then create this checkout's database with
`bash scripts/lane-db.sh "$PWD"`; the suites read the file it writes, `.lane-db.env`.

## Worker and service tests on Postgres

Use `runtimePg()` from `test/support/runtime-pg.ts` inside the suite. It starts a disposable
Postgres server through Docker, applies the production grants and row policies, and checks
the login. The default for a worker test is the worker login. Service tests use the API login.
Keep the database handle inside a hook or test so setup runs before the first connection.

Use `pg.db` for the code under test and `pg.anotherConnection()` for a second runtime session.
A worker started with `pg.databaseUrl` gets the same restricted login. Use `pg.fixtures` or
`pg.fixtureSql()` explicitly for setup, a held lock or assertions spanning accounts. Close any
raw fixture connection. The harness closes its pools and drops its server after the suite.

The worker sync tests demonstrate the split between the roster and an account. The service
lifecycle tests use the same roster lookup as the hosted pass and exercise self-hosting separately.
