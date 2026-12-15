import type { EngineMessage } from "@ohmail/wire";
import { EAGER_BODIES_MAX } from "./options.js";
import { messageTime, olderFirst } from "./server-wire.js";

type Rank = { id: string; t: number };

function siftDown(heap: Rank[], index: number): void {
  const item = heap[index];
  while (true) {
    let child = index * 2 + 1;
    if (child >= heap.length) break;
    if (child + 1 < heap.length && olderFirst(heap[child + 1], heap[child]) < 0) child++;
    if (olderFirst(item, heap[child]) <= 0) break;
    heap[index] = heap[child];
    index = child;
  }
  heap[index] = item;
}

/** Keep the oldest winner at the root, then reverse the body cache's eviction order. */
export function newestBodies(entries: readonly { id: string; entity: EngineMessage }[]): Rank[] {
  const initial = entries.length <= EAGER_BODIES_MAX ? entries : entries.slice(0, EAGER_BODIES_MAX);
  const winners = initial.map(({ id, entity }) => ({ id, t: messageTime(entity) }));
  if (entries.length > EAGER_BODIES_MAX) {
    for (let i = Math.floor(winners.length / 2) - 1; i >= 0; i--) siftDown(winners, i);
    const candidate = { id: "", t: 0 };
    for (let i = winners.length; i < entries.length; i++) {
      candidate.id = entries[i].id;
      candidate.t = messageTime(entries[i].entity);
      if (olderFirst(candidate, winners[0]) <= 0) continue;
      winners[0].id = candidate.id;
      winners[0].t = candidate.t;
      siftDown(winners, 0);
    }
  }
  return winners.sort((a, b) => olderFirst(b, a));
}
