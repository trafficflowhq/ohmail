export type StatementClass =
  "begin" | "commit" | "rollback" | "binding" | "select" | "insert" | "update" | "delete" | "other";
type Sink = (kind: StatementClass) => void;
type PoolEvents = {
  occupancy(connection: object, inUse: boolean): void;
  wait(query: object): void;
  ready(query: object): void;
};

let sink: Sink | undefined;
let events: PoolEvents | undefined;

export function setStatementSink(next?: Sink, pool?: PoolEvents): void {
  sink = next;
  events = pool;
}

function count(text: string): void {
  const word = /^\s*(begin|commit|rollback|select|insert|update|delete)\b/i.exec(text)?.[1]?.toLowerCase();
  const kind =
    word === "select" && /^\s*select\s+(?:pg_catalog\.)?set_config\s*\(/i.test(text)
      ? "binding"
      : ((word as StatementClass | undefined) ?? "other");
  sink?.(kind);
}

// The driver's shared options reach ordinary queries, reserved flights and LISTEN.
// Its debug option also makes query parameters enumerable on errors. Keep that off.
export function observeStatements(client: { options: object }): void {
  const shared = (client.options as { shared?: object }).shared;
  if (!shared) return;
  Object.defineProperties(shared, {
    statement: { get: () => sink && count },
    occupancy: { get: () => events?.occupancy },
    wait: { get: () => events?.wait },
    ready: { get: () => events?.ready },
  });
}
