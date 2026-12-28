import { displayAddress } from "../text/idn.js";
import { displayNameKey } from "../text/label-key.js";
import type { SearchFacetItem } from "./types.js";

/**
 * One display name over different addresses would press into a single choice matching both; the shared labels
 * are counted here, and each such pick wears the address itself, so its filter sends one sender only.
 * Precomposed and decomposed spellings of one accented name look alike; one NFC key counts and reserves both.
 * A name that equals another sender's displayed address would label that sender's own row twice; the
 * addresses on offer are reserved once here, and such a row wears its own address instead.
 */
export function apartSenderLabels(
  candidates: readonly { readonly raw: string; readonly label: string }[],
): Map<string, string> {
  const shared = new Map<string, number>();
  for (const { label } of candidates) {
    const key = displayNameKey(label);
    shared.set(key, (shared.get(key) ?? 0) + 1);
  }
  const reserved = new Set(candidates.map(({ raw }) => displayNameKey(displayAddress(raw))));
  const out = new Map<string, string>();
  for (const { raw, label } of candidates) {
    const key = displayNameKey(label);
    out.set(raw, (shared.get(key) ?? 0) > 1 || reserved.has(key) ? displayAddress(raw) : label);
  }
  return out;
}

/**
 * The chips a restored sender joins, each wearing a name no other chip wears. The pressed facet is counted among
 * them, so a name it shares with a chip on the list puts both on their addresses; the restored chip wears the
 * label its address earns there.
 */
export function relabeledSenders(
  items: readonly SearchFacetItem[],
  raw: string,
  label: string,
): { readonly items: SearchFacetItem[]; readonly label: string } {
  const worn = apartSenderLabels([
    ...items.flatMap((other) =>
      other.pick.group === "from" && other.pick.raw !== null
        ? [{ raw: other.pick.raw, label: other.label }]
        : [],
    ),
    { raw, label },
  ]);
  const relabeled = items.map((other) => {
    if (other.pick.group !== "from" || other.pick.raw === null) return other;
    const next = worn.get(other.pick.raw) ?? other.label;
    return { ...other, pick: { ...other.pick, key: next }, label: next };
  });
  return { items: relabeled, label: worn.get(raw) ?? label };
}
