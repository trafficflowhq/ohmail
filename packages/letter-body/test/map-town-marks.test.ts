import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

const places = (text: string) => contactRuns(text).filter((run) => run.kind === "place");

/** Towns written with a mark of its own after the letter it belongs to, and the same town precomposed. */
const towns = ["Zu\u0308rich", "Gene\u0300ve", "Zürich"] as const;

for (const town of towns) {
  it(`asks the maps for the whole town when its marks are separate characters: ${town}`, () => {
    const text = `At: Musterweg 7, 8000 ${town}`;
    const runs = places(text);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.at).toBe(4);
    expect(runs[0]!.text).toBe(text.slice(4));
    expect(new URL(runs[0]!.href).searchParams.get("query")).toBe(text.slice(4));
  });
}