import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  imapDevice,
  type DeviceOptions,
  type Observer,
} from "../../packages/organizer/test/perf/worker-clients.js";
import { apiRoutes, type ApiDeps } from "@trafficflow/api";
import { parseRef } from "@trafficflow/core/adapters/imap";
import { bindDb } from "@trafficflow/db";
import type { OwnedDb } from "@trafficflow/db/cloud";
import { messageService } from "@trafficflow/services/mail";

type Device = { config: DeviceOptions; accountId: string; mailboxId: string };
type Event = "arrival" | "other_folder" | "device_move" | "device_flag" | "api_move";
const route = apiRoutes.find((r) => r.pattern === "/messages/:id/move" && r.method === "POST")!;

export async function activity(
  devices: Device[],
  db: OwnedDb["db"],
  control: Observer,
  start: number,
  duration: number,
  letter: (n: number) => Buffer,
  signal: AbortSignal,
) {
  const pause = (ms: number) => sleep(ms, undefined, { signal });
  const samples: { event: Event; at: number; ms: number | null; error?: boolean }[] = [];
  const tasks: Promise<void>[] = [];
  const end = start + duration;
  const perform = async (box: Device, event: Event, n: number, at: number) => {
    await pause(Math.max(0, at - Date.now()));
    const sample = { event, at: Date.now() - start, ms: null as number | null, error: false };
    samples.push(sample);
    const client = imapDevice(box.config);
    try {
      await client.connect();
      const arrival = event === "arrival" || event === "other_folder";
      const subject = "Letter " + String(n).padStart(4, "0");
      const rows = () => control`select m.id, m.unread, f.observed_folder,
        m.native_locator->>'folder' folder, m.native_locator->>'ref' uid from messages m
        left join folder_state f on f.message_id=m.id where m.mailbox_id=${box.mailboxId} and m.subject=${subject}`;
      const [source] = arrival ? [] : await rows();
      if (!arrival && !source?.uid) throw Error("missing control");
      const target = "Work";
      let uid = 0;
      if (source) {
        const box = await client.mailboxOpen(event === "api_move" ? target : source.folder);
        const ref = parseRef(source.uid);
        if (event !== "api_move" && ref.uidValidity !== String(box.uidValidity)) throw Error("stale control");
        uid = ref.uid;
      }
      const began = Date.now();
      if (arrival) await client.append(event === "arrival" ? "INBOX" : target, letter(n));
      if (event === "device_move") await client.messageMove(uid, target, { uid: true });
      if (event === "device_flag") await client.messageFlagsAdd(uid, ["\\Seen"], { uid: true });
      if (event === "api_move") {
        const req = new Request("http://localhost/messages/" + source!.id + "/move", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ folder: target }),
        });
        const deps = {
          db: bindDb(db, { account: box.accountId }),
          now: () => new Date(),
          requestId: randomUUID(),
          session: { accountId: box.accountId },
          services: { message: messageService },
        } as unknown as ApiDeps;
        const response = await route.handler(req, deps, { id: source!.id });
        if (!response.ok) throw Error("API refused");
      }
      while (Date.now() < Math.min(end, began + 180000)) {
        if (event === "api_move") {
          const hits = await client.search({ header: { subject } }, { uid: true });
          if (Array.isArray(hits) && hits.length) {
            sample.ms = Date.now() - began;
            break;
          }
        } else {
          const [row] = await rows();
          if (
            row &&
            (event === "arrival" ||
              (event === "device_flag" ? !row.unread : (row.observed_folder ?? row.folder) === target))
          ) {
            sample.ms = Date.now() - began;
            break;
          }
        }
        await pause(100);
      }
    } catch {
      sample.error = true;
    } finally {
      await client.logout().catch(() => client.close());
    }
  };
  for (const [i, box] of devices.entries()) {
    const schedule = (event: Event, perHour: number, first: number, ordinal: number) => {
      const gap = 3600000 / perHour;
      // Distribute fractional events in short windows across the fleet.
      const events = Math.round(((i + 1) * duration) / gap) - Math.round((i * duration) / gap);
      for (let j = 0; j < events; j++) {
        const time = start + first + gap * j + (i % 32) * 1000;
        if (time < end) tasks.push(perform(box, event, j * 6 + ordinal, time));
      }
    };
    schedule("arrival", 16, 20000, 300);
    schedule("other_folder", 4, 120000, 301);
    schedule("device_flag", 4, 150000, 4);
    schedule("device_move", 2, 360000, 2);
    schedule("api_move", 2, 540000, 3);
  }
  await Promise.all([...tasks, pause(Math.max(0, end - Date.now()))]);
  return samples;
}
