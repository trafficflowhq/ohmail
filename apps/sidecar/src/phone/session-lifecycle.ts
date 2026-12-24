/**
 * SESSIONS OF OTHER DEVICES, NOT IN THIS BUILD — substituted for `./auth/session-lifecycle.js` where the
 * `@trafficflow/services/auth` entry names it. The machinery mints, renews and ends the sessions of
 * devices paired with a host, and a phone hosts nobody: its pairing routes are an empty table
 * (`./host-pair-routes.ts`), and its one session is the launch's own (`identity.ts`). The one question
 * the engine asks is whose erased account a bearer was, and a local store erases none, so that is
 * answered as the real class answers it. Everything else refuses by name. About 39 KB stay out.
 */
const answered = { bearerOfErasedAccount: async () => null };

export function makeSessionLifecycle(): object {
  return new Proxy(answered, {
    get: (own, name) => (Object.hasOwn(own, name) ? own[name as keyof typeof own] : async () => {
      throw new Error(`the phone engine pairs no devices and keeps no session but its own: ${String(name)}() was called`);
    }),
  });
}
