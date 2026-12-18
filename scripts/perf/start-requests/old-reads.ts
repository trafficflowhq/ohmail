import { createHash } from "node:crypto";
import { apiRoutes, createApp, type HelloConfig } from "@trafficflow/api";
import { calendarRoutes } from "@trafficflow/api/calendar";
import { accounts, users, mailboxes } from "@trafficflow/db";
import { calendarFeed } from "@trafficflow/services/calendar";
import { FIXED_NOW, makeDeps, perRequest, req, seedSessionFor } from "../../../packages/api/test/helpers.js";

/** Capture only byte digests. A mismatch names the read without printing its contents. */
export async function oldReads() {
  const app = createApp([...apiRoutes, ...calendarRoutes]);
  const rig = await makeDeps();
  const accountId = "00000000-0000-4000-8000-000000000001";
  const userId = "00000000-0000-4000-8000-000000000002";
  const mailbox = "00000000-0000-4000-8000-000000000003";
  const address = "reader" + "@" + "fixture.invalid";
  await rig.db.insert(accounts).values({ id: accountId, name: "Example", createdAt: FIXED_NOW });
  await rig.db.insert(users).values({
    id: userId, accountId, email: address, displayName: "Example", emailVerifiedAt: FIXED_NOW, createdAt: FIXED_NOW,
  });
  await rig.db.insert(mailboxes).values({ id: mailbox, accountId, provider: "imap", address, createdAt: FIXED_NOW });
  const person = await seedSessionFor(rig.db, { accountId, userId, now: FIXED_NOW });
  const hello: HelloConfig = {
    flavor: "managed", needsSetup: false,
    auth: { password: true, totp: true, webauthn: true, publicSignup: false },
    features: { sse: false, staging: false, ai: false, pairing: false, remoteImages: false, scheduleFiles: false },
  };
  const records: Record<string, number[]> = {};
  for (const path of [
    "/auth/session", "/hello", "/account/access", "/sync/snapshot?limit=40", "/mailboxes",
    "/consent", "/calendar/settings", "/screener?limit=200&live=1", "/screener/unscreened", "/screener/auto-filed",
    "/account/ai", "/organizer-requests", "/away-responder", "/account/screening?needsAction=1",
    "/consent/seed", "/messages/timeline?zone=Europe/Zurich", "/mailboxes/" + mailbox + "/profile-import",
    "/sync?since=" + Buffer.from("0").toString("base64url"),
  ]) {
    const res = await app.handle(req("GET", path, { bearer: person.token }), perRequest({
      ...rig.deps, db: rig.db, hello, services: { ...rig.deps.services, calendar: calendarFeed },
    }));
    if (!res.ok) throw new Error(path + " returned " + res.status);
    const headers = Array.from(res.headers, ([name, value]) => [name, name === "x-request-id" ? "present" : value]);
    const digest = createHash("sha256").update(JSON.stringify([res.status, headers])).update(new Uint8Array(await res.arrayBuffer()));
    records[path] = [...digest.digest()];
  }
  return records;
}
