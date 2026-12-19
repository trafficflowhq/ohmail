import type { ReaderBody } from "../../src/reader/index.js";

export const letterBody: ReaderBody & { preload: () => Promise<void> };
