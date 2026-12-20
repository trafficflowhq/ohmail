// Run with node --import tsx after scripts/lane-db.sh, against disposable local services.
// PROFILE ACCOUNTS WIDTH SECONDS SETTLE [quiet|active|verify|off|control]
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { loadavg } from "node:os";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { databaseObserver, imapDevice } from "../../packages/organizer/test/perf/worker-clients.js";
import { StaticKeyProvider, createLogger } from "@trafficflow/core";
import { accounts, mailboxes, mailboxCredentials } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { pollIntervalMsFrom, quietConfigFrom } from "../../apps/worker/src/config.js";
import { startWorker } from "../../apps/worker/src/index.js";
import { truncateAll } from "../../apps/worker/test/_isolateddb.js";
import { serviceAddresses } from "../../test/support/services.ts";
import { baseUrlFrom, parseLaneEnv } from "../lane-db.mjs";

const [profile, height, width, seconds, settle, mode = "quiet"] = process.argv.slice(2);
const scripted = mode === "verify" || mode === "control";
// Active changes outside INBOX wait for a real poll. Match the worker setting
// on both sides and report it alongside the end-to-end samples.
const pollIntervalMs = scripted ? 600001 : pollIntervalMsFrom(process.env);
const total = Number(height) * Number(width);
const keyProvider = StaticKeyProvider.fromSecret(Buffer.alloc(32, 23));
const send = (data: object) => process.send!(data);
const progress = (phase: string) => console.error(phase);
const lane = new URL(parseLaneEnv(readFileSync(".lane-db.env", "utf8"))!);
const local = (host: string) => ["localhost", "127.0.0.1", "[::1]"].includes(host);
if (!local(lane.hostname) || !/^\/trafficflow_l_[a-f0-9]{12}$/.test(lane.pathname))
  throw Error("local lane required");

async function workerProcess(database: string) {
  lane.pathname = database;
  lane.searchParams.set("application_name", "quiet-cost-worker");
  let cycles = 0;
  let errors = 0;
  let poll: () => void;
  const interval = globalThis.setInterval;
  if (scripted)
    globalThis.setInterval = ((fn, ms, ...rest) => {
      if (ms === 600001) poll = fn;
      return interval(fn, ms, ...rest);
    }) as typeof setInterval;
  const worker = await startWorker({
    databaseUrl: lane.href,
    keyProvider,
    sentDomain: "example.invalid",
    ...quietConfigFrom(process.env),
    meter: mode !== "off" && mode !== "control",
    imapIdle: profile !== "noidle",
    pollIntervalMs,
    ...(scripted && {
      rosterIntervalMs: 600000,
      syncKickFloorMs: 600000,
      lockHeartbeatMs: 60000,
      alertIntervalMs: 600000,
    }),
    mailboxRetryMs: 60000,
    maxSyncFailures: 50,
    logger: createLogger({
      service: "worker",
      level: "info",
      sink: (line) => {
        const item = JSON.parse(line);
        if (item.event === "cycle_phases") cycles++;
        if (item.level === "error") errors++;
      },
    }),
  });
  globalThis.setInterval = interval;
  const turn = async () => {
    const before = cycles;
    poll();
    for (let i = 0; i < 3000 && cycles === before; i++) await sleep(10);
    if (cycles === before) throw Error("cycle did not finish");
    await sleep(100);
  };
  if (scripted) {
    await sleep(500);
    await turn();
    await turn();
    await sleep(2200);
  }
  for (let i = 0; i < 1200 && worker.stats().mailboxes !== total; i++) await sleep(100);
  if (worker.stats().mailboxes !== total) throw Error("attachment count");
  send({ ready: true });
  const delay = scripted ? undefined : monitorEventLoopDelay({ resolution: 100 });
  let cpu = process.cpuUsage();
  const peaks: Record<string, number> = {};
  const sampleHealth = () => {
    const { background, idleMissing, pullOverdue, quietTripped, quietFullOverdue } = worker.stats();
    const counters = {
      idleMissing, pullOverdue, quietTripped, quietFullOverdue,
      wakeLoops: background?.wakeLoops, zeroAcks: background?.zeroAcks, shortWrites: background?.shortWrites,
    };
    for (const [key, count] of Object.entries(counters))
      if (count !== undefined) peaks[key] = Math.max(peaks[key] ?? 0, count);
  };
  let sampling: ReturnType<typeof setInterval> | undefined;
  process.on("message", async (action) => {
    if (action === "start") {
      cycles = errors = 0;
      sampleHealth();
      sampling = interval(sampleHealth, 1000);
      sampling.unref();
      worker.costWindow?.();
      delay?.enable();
      cpu = process.cpuUsage();
      if (scripted) for (let i = 0; i < 5; i++) await turn();
      send({ started: true });
    } else if (action === "end") {
      clearInterval(sampling);
      sampleHealth();
      const usage = process.cpuUsage(cpu);
      delay?.disable();
      send({
        counts: worker.costWindow?.(),
        peaks,
        cpuUs: usage.user + usage.system,
        loopMaxMs: delay && Math.round(delay.max / 1e6),
        loopP99Ms: delay && Math.round(delay.percentile(99) / 1e6),
        cycles,
        errors,
        rssKiB: process.resourceUsage().maxRSS,
        attached: worker.stats().mailboxes,
      });
    } else {
      await worker.stop();
      process.disconnect();
    }
  });
}

// Count tagged command starts independently, skipping continuation lines and literal octets.
function wire(host: string, port: number) {
  const verbs: Record<string, number> = {};
  const server = createServer((socket) => {
    const peer = connect(port, host);
    socket.on("error", () => peer.destroy());
    peer.on("error", () => socket.destroy());
    let pending = "";
    let skip = 0;
    socket.on("data", (chunk) => {
      pending += chunk.toString("latin1");
      while (pending.length >= skip) {
        pending = pending.slice(skip);
        skip = 0;
        const end = pending.indexOf("\r\n");
        if (end < 0) break;
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        skip = Number(/\{(\d+)\+?\}$/.exec(line)?.[1] ?? 0);
        const verb = line === "DONE" ? line : /^[a-f\d]+ ((?:UID )?[A-Z]+)\b/i.exec(line)?.[1];
        if (verb) verbs[verb] = (verbs[verb] ?? 0) + 1;
      }
    });
    socket.pipe(peer).pipe(socket);
  });
  return { server, verbs };
}

async function run() {
  if (
    !["greenmail", "dovecot", "noidle"].includes(profile!) ||
    !Number.isInteger(total) ||
    total < 0 ||
    total > 64 ||
    !(Number(seconds) >= 0 && Number(settle) >= 0)
  )
    throw Error("arguments");
  const admin = new URL(baseUrlFrom(process.env));
  if (admin.host !== lane.host || !local(admin.hostname) || admin.username === lane.username)
    throw Error("local observer required");
  const endpoint = serviceAddresses(process.env, process.cwd(), admin.href)[
    profile === "greenmail" ? "greenmail" : "dovecot"
  ][0]!;
  if (!local(endpoint.host)) throw Error("local IMAP required");
  const observer = databaseObserver(admin.href, 1);
  const database = "quiet_" + randomUUID().replaceAll("-", "");
  const proxy = wire(endpoint.host, endpoint.port);
  const devices = [];
  let child;
  let phase = "creating";
  const progressTimer = setInterval(() => progress(phase), 60000);
  const abort = new AbortController();
  // The count campaign gates starts, then retains the load trace through brief spikes.
  // A timing control also requires a quiet host throughout its measurement.
  const timing = process.argv[8] === "timing";
  const hostLoad: number[] = [];
  const checkLoad = () => {
    const load = loadavg()[0]!;
    if (phase === "measuring") hostLoad.push(load);
    if (!scripted && Number(seconds) >= 1200 && (timing ? load >= 20 : phase === "creating" && load >= 32)) {
      process.exitCode = 75;
      abort.abort();
    }
  };
  const loadTimer = setInterval(checkLoad, 5000);
  try {
    checkLoad();
    abort.signal.throwIfAborted();
    await observer`create database ${observer(database)} template ${observer(lane.pathname.slice(1))}`;
    admin.pathname = database;
    // A suite may already have used the lane database. Empty only the disposable clone.
    if (admin.pathname !== "/" + database) throw Error("unexpected database");
    await truncateAll(admin.href);
    const control = databaseObserver(admin.href, 2);
    const owned = makeOwnedDb(admin.href);
    try {
      await control`create extension if not exists pg_stat_statements`;
      const stats = async () =>
        (
          await control`
        select coalesce(sum(calls),0)::int calls, coalesce(sum(ms),0) ms, json_object_agg(kind,ms) classes from (
        select case when query ~* '^\\s*select\\s+set_config' then 'binding'
          else coalesce(lower(substring(query from '(?i)^\\s*(select|insert|update|delete|begin|commit|rollback)\\y')), 'other') end kind,
          sum(calls) calls, sum(total_exec_time) ms
        from pg_stat_statements where userid=(select oid from pg_roles where rolname=${lane.username})
        and dbid=(select oid from pg_database where datname=current_database()) group by 1) by_kind`
        )[0]!;
      proxy.server.listen(0, "127.0.0.1");
      await once(proxy.server, "listening");
      const port = (proxy.server.address() as { port: number }).port;
      const capabilities: string[] = [];
      const folders = ["INBOX", "Sent", "Archive", "Lists", "Work", "Notes"];
      phase = "seeding";
      for (let i = 0; i < Number(height); i++) {
        const accountId = randomUUID();
        await owned.db.insert(accounts).values({ id: accountId, name: "fixture" });
        for (let j = 0; j < Number(width); j++) {
          abort.signal.throwIfAborted();
          const user = [randomUUID(), "example.invalid"].join("@");
          const pass =
            profile === "greenmail"
              ? randomUUID()
              : readFileSync("test/dovecot/dovecot.conf", "utf8").match(/password=(\S+)/)![1]!;
          const config = { ...endpoint, secure: false, auth: { user, pass } };
          const device = imapDevice(config);
          await device.connect();
          if (!devices.length)
            capabilities.push(
              ...["IDLE", "CONDSTORE", "QRESYNC", "LIST-STATUS"].filter((v) => device.capabilities.has(v)),
            );
          const [box] = await owned.db
            .insert(mailboxes)
            .values({
              accountId,
              provider: "imap",
              address: user,
              organizerRole: "organizer",
              organizeConsentedAt: new Date(),
            })
            .returning();
          const secret = await keyProvider.encrypt(pass);
          await owned.db.insert(mailboxCredentials).values({
            accountId,
            mailboxId: box!.id,
            transport: "imap",
            secretEnc: secret.ciphertext,
            keyVersion: secret.keyVersion,
            meta: { host: "127.0.0.1", port, secure: false, user },
          });
          devices.push({ config, accountId, mailboxId: box!.id });
          const existing = await device.list();
          for (const folder of folders)
            if (!existing.some((f) => f.path === folder)) await device.mailboxCreate(folder);
          try {
            for (let n = 0; n < (scripted ? 6 : 200); n++) {
              abort.signal.throwIfAborted();
              await device.append(folders[n % 6]!, letter(n));
            }
          } finally {
            await device.logout();
          }
        }
      }
      phase = "starting";
      child = fork(import.meta.filename, process.argv.slice(2), {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      const request = (action: string) =>
        new Promise<any>((resolve, reject) => {
          const died = () => reject(Error("worker exited"));
          child.once("exit", died);
          child.once("message", (data) => {
            child.off("exit", died);
            if (data.failure) {
              progress("worker failed at " + data.failure);
              reject(Error("worker startup"));
            } else resolve(data);
          });
          child.send(action);
        });
      await request(database);
      phase = "settling";
      await sleep(Number(settle) * 1000, undefined, { signal: abort.signal });
      const [seeded] = await control`select count(*)::int n from messages`;
      progress("committed rows before sampling " + seeded!.n);
      const freshness = async () => {
        const [row] = await control`select count(*) filter (where age > interval '15 minutes')::int stale,
          coalesce(max(extract(epoch from age)),0)::float age from
          (select now() - greatest(created_at,last_sync_at,inbox_checked_at,sync_progress_at) age
            from mailboxes where status='connected') as visits`;
        return { stale: row!.stale, age: row!.age };
      };
      let oldest = (await freshness()).age;
      let samplingError = false;
      const timer = setInterval(() => {
        void freshness().then(row => { oldest = Math.max(oldest, row.age); }, () => { samplingError = true; });
      }, 10000);
      timer.unref();
      const before = await stats();
      for (const verb of Object.keys(proxy.verbs)) delete proxy.verbs[verb];
      const start = Date.now();
      phase = "measuring";
      checkLoad();
      await request("start");
      const latencies =
        mode === "active"
          ? await (
              await import("./worker-activity.mts")
            ).activity(devices, owned.db, control, start, Number(seconds) * 1000, letter, abort.signal)
          : await sleep(Number(seconds) * 1000, undefined, { signal: abort.signal });
      const result = await request("end");
      const duration = Date.now() - start;
      checkLoad();
      abort.signal.throwIfAborted();
      phase = "finished";
      clearInterval(timer);
      const after = await stats();
      const last = await freshness();
      const executionByClass = Object.fromEntries(
        Object.keys(after.classes ?? {}).map((kind) => [
          kind,
          after.classes[kind] - (before.classes?.[kind] ?? 0),
        ]),
      );
      const calls = after.calls - before.calls;
      const commands = Object.values(proxy.verbs).reduce((a, b) => a + b, 0);
      const output = {
        profile,
        accounts: Number(height),
        width: Number(width),
        mode,
        pollIntervalMs,
        duration,
        capabilities,
        ...result,
        freshness: { stale: last.stale, oldest: Math.max(oldest,last.age), samplingError },
        seeded: seeded!.n,
        hostLoad,
        provisionalTiming: !timing,
        latencies,
        calls,
        executionByClass,
        executionMs: after.ms - before.ms,
        commands,
        verbs: { ...proxy.verbs },
      };
      console.log(JSON.stringify(output));
      if (mode === "verify") {
        // Every mailbox in this rig shares one endpoint. Compare the worker with the separate seed client.
        const fleet = result.counts?.capabilities?.all;
        const offered = (...features: string[]) =>
          features.every((feature) => capabilities.includes(feature)) ? total : 0;
        const checks = {
          capabilities:
            fleet?.mailboxes === total &&
            fleet.idle === offered("IDLE") &&
            fleet.condstore === offered("CONDSTORE") &&
            fleet.qresync === offered("QRESYNC") &&
            fleet.listStatus === offered("LIST-STATUS") &&
            fleet.listStatusAndCondstore === offered("LIST-STATUS", "CONDSTORE"),
          statements: calls > 0 && result.counts?.statements === calls,
          commands: commands > 0 && result.counts?.commands === commands,
          cycles: result.cycles >= 5,
        };
        for (const [what, ok] of Object.entries(checks))
          if (!ok) {
            progress("failed " + what);
            process.exitCode = 1;
          }
      }
    } finally {
      if (child?.connected) {
        child.send("stop");
        await once(child, "exit");
      }
      await owned.close();
      await control.end();
    }
  } finally {
    clearInterval(progressTimer);
    clearInterval(loadTimer);
    proxy.server.close();
    await observer`drop database if exists ${observer(database)} with (force)`;
    await observer.end();
  }
}

function letter(n: number) {
  const sender = ["fixture", "example.invalid"].join("@");
  return Buffer.from(
    [
      `From: ${sender}`,
      `Message-ID: <${n}.${sender}>`,
      `Subject: Letter ${String(n).padStart(4, "0")}`,
      `Date: ${new Date().toUTCString()}`,
      "",
      "Invented letter.",
    ].join("\r\n"),
  );
}

function fail(error: Error) {
  const lines =
    error.stack
      ?.split("\n")
      .flatMap((l) => l.match(/\.mts:(\d+)/)?.[1] ?? [])
      .join(",") || "unknown";
  if (process.send) {
    process.send({ failure: lines }, () => process.exit(1));
    return;
  }
  console.error("measurement failed at", lines);
  process.exit(process.exitCode === 75 ? 75 : 1);
}
if (process.send) process.once("message", (db) => workerProcess(String(db)).catch(fail));
else run().catch(fail);
