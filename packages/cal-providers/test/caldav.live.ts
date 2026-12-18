import { expect } from "vitest";
import { makeReader } from "../src/caldav/index.js";
import type { ChangeToken } from "../src/port.js";
import { suite } from "./support/night.ts";
import { openDav } from "./support/night-dav.ts";

export const discovery = suite("caldav", (n) => {
  let dav: Awaited<ReturnType<typeof openDav>>;
  return {
    "discovery and writable collection": async () => {
      dav = await openDav(n);
    },
    "paged events and token": async () => {
      const {
        connection: c,
        reader,
        signal,
        ids: [cal],
      } = dav;
      const check = (what: string, got: unknown, want: unknown) => expect(got, what).toEqual(want);
      const ids = new Set<string>();
      let events = 0;
      let left = 0;
      let pages = 0;
      let token: ChangeToken | null = null;
      let mode = "";
      for (let cursor: string | null = null; pages < 20;) {
        const answer = await reader.readChanges(c, cal, null, { limit: 2, cursor, window: null }, signal);
        if (!answer.ok) {
          check(`page ${pages + 1}`, answer.reason, "ok");
          break;
        }
        pages++;
        mode = answer.value.mode;
        left += answer.value.left.length;
        for (const item of answer.value.items) {
          if (item.kind !== "upsert") continue;
          ids.add(item.id);
          events++;
        }
        if (answer.value.cursor.kind === "end") {
          token = answer.value.cursor.token;
          break;
        }
        cursor = answer.value.cursor.value;
      }
      check("mode", mode, "whole");
      check("stored objects", ids.size, 5);
      check("events", events, 6);
      check("left out", left, 0);
      check("pages", pages, 3);
      check("a token to go on from", token !== null, cal.byToken);

      if (token !== null) {
        const again = await reader.readChanges(
          c,
          cal,
          token,
          { limit: 250, cursor: null, window: null },
          signal,
        );
        check(
          "the round from the token",
          again.ok
            ? `${again.value.mode} ${again.value.unchanged ? "unchanged" : again.value.items.length}`
            : again.reason,
          cal.byToken ? "delta 0" : "whole unchanged",
        );
        if (cal.byToken) {
          // A token the server never gave out stands for one it has thrown away.
          const dead = await reader.readChanges(
            c,
            cal,
            { provider: "caldav", value: "sync:http://sync.invalid/ns/sync/0000" },
            { limit: 250, cursor: null, window: null },
            signal,
          );
          check("a token the server does not know", dead.ok ? "read" : dead.reason, "token_gone");
        }
      }
    },
    ...(n.profile === "caldav"
      ? {
          "wrong password": async () => {
            // Last request, local only. Remove our collections before this deliberate refusal.
            await n.ledger.finish();
            const { connection: c, signal, deps, port } = dav;
            if (c.credential.kind !== "basic") throw Error();
            let refusedOnce = false;
            const reader = makeReader({
              ...deps,
              http: {
                async request(url, o) {
                  if (refusedOnce) throw Error("unexpected retry");
                  const r = await n.stop.ask(o.method, () => port.request(url, o), true);
                  refusedOnce = r.arrived && r.status === 401;
                  return r;
                },
              },
            });
            const refused = await reader.checkSignIn(
              {
                ...c,
                credential: {
                  kind: "basic",
                  user: c.credential.user,
                  password: () => ["not", "the", "password"].join("-"),
                },
              },
              signal,
            );
            expect(refused.ok ? "ok" : refused.reason).toBe("sign_in_refused");
            expect(refusedOnce).toBe(true);
          },
        }
      : {}),
  };
});
