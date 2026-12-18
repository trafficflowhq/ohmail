import type { Side } from "../cal-write-preview.live.ts";

/** Recorded API, store and provider answers, using the invented title from the request. */
export function previewReplay(label: Side["label"]) {
  let title = "",
    version = 0,
    enabled = true,
    clock = 0;
  const rows = new Map<string, { id: string; state: string; refusal: string | null; attempts: number }>();
  const side: Side = {
    label,
    calendarRowId: "kiln",
    connectionId: "studio",
    async marked(prefix) {
      return title.startsWith(prefix) ? [{ id: "trial", title, version: String(version) }] : [];
    },
    async held() {
      return { gone: !title, title, version: String(version), bytes: JSON.stringify([title, version]) };
    },
    async changeTheirs(_, value) {
      title = value;
      version++;
    },
    async remove() {
      title = "";
      return 204;
    },
  };
  async function api(
    method: string,
    path: string,
    o: { key?: string; body?: any } = {},
  ): Promise<{ status: number; json: any }> {
    if (path === "/calendar/settings") {
      if (method === "PATCH") enabled = o.body.enabled;
      return { status: 200, json: { enabledAt: enabled ? 1 : null } };
    }
    if (!enabled) return { status: 409, json: { error: { code: "calendar_off" } } };
    if (path.endsWith("/retry")) return { status: 409, json: { error: { code: "calendar_write_left" } } };
    if (method === "DELETE") return { status: 200, json: {} };
    const key = o.key!;
    if (!rows.has(key)) {
      const stale = !!o.body.change && o.body.base !== String(version);
      if (!stale) {
        title = o.body.event?.title ?? o.body.change?.title ?? "";
        version++;
      }
      rows.set(key, {
        id: key,
        state: stale ? "refused" : "applied",
        attempts: 1,
        refusal: stale ? "version_stale" : null,
      });
    }
    return { status: 202, json: { write: rows.get(key) } };
  }
  function rig<T>(verb: string, arg: string = ""): T {
    const answer: Record<string, unknown> = {
      row: rows.has(arg) ? [rows.get(arg)] : [],
      event: { provider_id: "trial", version_tag: String(version), title, updated_at: String(version) },
      count: 1,
      owed: 0,
      "lost-close": {},
      due: { at: new Date(clock).toISOString() },
      calendar: { next: new Date(++clock).toISOString(), token: String(clock) },
    };
    if (!(verb in answer)) throw Error();
    return answer[verb] as T;
  }
  return { side, api, rig };
}
