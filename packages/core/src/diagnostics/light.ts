/**
 * `@trafficflow/core/diagnostics/light`: what a window reads while it runs, without the diagnostic file's builder and
 * the log's field census behind it. The file itself is `@trafficflow/core/diagnostics`, loaded when a person writes one.
 */
export * from "./self-check.js";
export * from "./support.js";
export { sha256Hex } from "./sha256.js";
