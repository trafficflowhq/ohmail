import { makeTestDb } from "@trafficflow/db/testing";
import type { Tx } from "@trafficflow/db";
import { defineKnownSenderSuite } from "./_known-sender-suite.js";
import { defineKnownSenderWalkSuite } from "./_known-sender-walk-suite.js";

/**
 * A conversation the person took part in, and whom they know, on the in-process store: PGlite here, and
 * the device's SQLite when the `sqlite` project runs this file. Real Postgres is the `.pg` twin.
 */
defineKnownSenderSuite("in-process store", async () => (await makeTestDb()) as unknown as Tx);
defineKnownSenderWalkSuite("in-process store", async () => (await makeTestDb()) as unknown as Tx);
