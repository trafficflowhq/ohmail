declare const __OHMAIL_ENGINE_VERSION__: string | undefined;

/** The app version both engine bundlers bake in. Unbundled engines have no release version. */
export const BAKED_ENGINE_VERSION: string | undefined =
  typeof __OHMAIL_ENGINE_VERSION__ === "string" ? __OHMAIL_ENGINE_VERSION__ : undefined;
