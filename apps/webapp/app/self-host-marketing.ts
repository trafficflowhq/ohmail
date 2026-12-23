/**
 * Is this the self-host build? Read here and not from `app/hello.ts`, which imports the API client, because static
 * server pages ask it. The value cannot drift: a build refuses a `NEXT_PUBLIC_OHMAIL_FLAVOR` it did not derive itself.
 */
export const SELF_HOST_BUILD = process.env.NEXT_PUBLIC_OHMAIL_FLAVOR === "selfhost";
