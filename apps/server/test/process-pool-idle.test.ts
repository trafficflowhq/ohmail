import { afterAll, describe, expect, it } from "vitest";
import { closePooledDbs, POOLED_IDLE_TIMEOUT_S, PROCESS_IDLE_TIMEOUT_S } from "@trafficflow/db/cloud";
import { pooledDbPort } from "../src/deps.js";

/** Which server keeps its idle database connections: one that runs on, and never a function that may be suspended. */
afterAll(async () => { await closePooledDbs(); });

const idle = (db: unknown): number => (db as { $client: { options: { idle_timeout: number } } }).$client.options.idle_timeout;

describe("the pools behind one server", () => {
  it.each([[true, PROCESS_IDLE_TIMEOUT_S], [false, POOLED_IDLE_TIMEOUT_S]])("runs on: %s, idle for %i seconds", (runsOn, seconds) => {
    const port = pooledDbPort("postgres://u:p@127.0.0.1:1/server_pools", runsOn);
    for (const write of [false, true]) expect([idle(port.request(write)), idle(port.session(write))]).toEqual([seconds, seconds]);
    expect(idle(port.brief(100))).toBe(POOLED_IDLE_TIMEOUT_S);
  });
});
