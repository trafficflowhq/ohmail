/** A letter's tags in the reading head, each whole, as the kit's capsule. A tag the mirror does not hold is not drawn. */
import type { TagEntity } from "@ohmail/wire";
import { Tag } from "@ohmail/ui/base";
import { useMirror } from "@ohmail/app-logic/reader";
import { useTagsPreference } from "../tags/preference.js";

export function Tags({ labels }: { labels: readonly string[] }) {
  const { mirror } = useMirror();
  return (
    <>
      {labels.flatMap((id) => {
        const tag = mirror?.get<TagEntity>("tag", id);
        return tag ? [<Tag key={id}>{tag.name}</Tag>] : [];
      })}
    </>
  );
}

/** The tags the reading head wears beside its subject, while tags are on; none for a letter without any. */
export function useHeadTags(labels: readonly string[] | undefined) {
  const { enabled } = useTagsPreference();
  return enabled && labels && labels.length > 0 ? <Tags labels={labels} /> : undefined;
}
