/**
 * The reader's body entry: the only file of this package that loads the letter's renderer. A shell that draws
 * letters imports it and hands it to `readerEntry`; one that does not, never downloads the renderer.
 */
import type { ReaderBody } from "../ports.js";
import { lazyView } from "../../frame/lazy-view.js";

export const letterBody = lazyView(() =>
  import("./LetterBody.js").then((m) => ({ default: m.LetterBody })),
) satisfies ReaderBody;
