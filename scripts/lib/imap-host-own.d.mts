/** Declarations for `imap-host-own.mjs`, so the census that reads it can be typechecked. */
export declare function code(src: string): string;
export declare const OPENS_IMAP: RegExp;
export declare const DERIVES_IMAP_HOST: RegExp[];
export declare const HOST_OWNERS: ReadonlySet<string>;
export declare const GREENMAIL_EDGES: RegExp[];
export declare function isGreenmailEdge(spec: string): boolean;
