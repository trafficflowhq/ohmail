/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";

/**
 * ── EMBEDDED (`cid:`) IMAGES WITH A SPACE BEFORE THEIR BRACKETED ID ──────────────────────
 *
 * Senders write `cid: <Logo>` as often as `cid:<Logo>`. The id reader must strip the space
 * before it looks for the brackets, or the bracket survives into the id and nothing matches.
 * The shape mirrors the sister test: jsdom, a dynamic import of the sanitizer, its own PNG.
 */

type Mod = typeof import("../../../packages/letter-body/src/MessageBody.js");
const mod = async (): Promise<Mod> => import("../../../packages/letter-body/src/MessageBody.js");

async function clean(html: string, opts: Parameters<Mod["sanitizeMailHtml"]>[1] = {}) {
  const { sanitizeMailHtml } = await mod();
  return sanitizeMailHtml(html, opts);
}

/** A well-formed tiny PNG data URI — the only shape a resolved embedded image may take. */
const PNG_URI = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";

/** A 1×1 transparent GIF is what every unresolved or refused image is blanked to. */
const BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

describe("sanitizeMailHtml — a space before the bracketed cid", () => {
  it("space before a bracketed id: reported as the bare id, resolved when mapped", async () => {
    // Without a map nothing resolves, so the outstanding id must be the bare id — no bracket,
    // no leading space.
    const bare = await clean(`<img src="cid: &lt;Logo&gt;">`);
    expect(bare.cids, "the outstanding id is the bare id").toEqual(["Logo"]);

    const mapped = await clean(`<img src="cid: &lt;Logo&gt;">`, {
      cidImages: new Map([["Logo", PNG_URI]]),
    });
    expect(mapped.html, "the map's bytes land in place").toContain(`src="${PNG_URI}"`);
    expect(mapped.cids, "nothing left for the shell to fetch").toEqual([]);

    // Repeat with spaces inside the brackets: same id, same outcome.
    const spacedBare = await clean(`<img src="cid: &lt; Logo &gt;">`);
    expect(spacedBare.cids, "inside spaces do not survive either").toEqual(["Logo"]);

    const spacedMapped = await clean(`<img src="cid: &lt; Logo &gt;">`, {
      cidImages: new Map([["Logo", PNG_URI]]),
    });
    expect(spacedMapped.html).toContain(`src="${PNG_URI}"`);
    expect(spacedMapped.cids).toEqual([]);
  });

  it("the lookup stays case-sensitive: a lower-case key leaves the id unresolved", async () => {
    // Ids are reported distinct, so both shapes land as one outstanding id.
    const unresolved = await clean(`<img src="cid:Logo"><img src="cid: &lt;Logo&gt;">`, {
      cidImages: new Map([["logo", PNG_URI]]),
    });
    expect(unresolved.cids, "a lower-case key resolves nothing").toEqual(["Logo"]);
    expect(unresolved.html, "nothing resolves").not.toContain("cid:");
    expect(unresolved.html).toContain(BLANK);
    expect(unresolved.blocked, "a local cid is never blocked, resolved or not").toEqual([]);

    // With the key as written, plain and bracketed both resolve.
    const resolved = await clean(`<img src="cid:Logo"><img src="cid:&lt;Logo&gt;">`, {
      cidImages: new Map([["Logo", PNG_URI]]),
    });
    expect(resolved.html, "both shapes resolve").toContain(`src="${PNG_URI}"`);
    expect(resolved.cids).toEqual([]);
    expect(resolved.blocked).toEqual([]);
  });
});