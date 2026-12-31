import { buildReplaced } from "./build-replaced";

/** The gaps between the asks: a third of a second, a second, three seconds. */
export const ASK_AGAIN_MS: readonly number[] = [300, 1_000, 3_000];

/** Offline at the end of a wait: hold for the browser's own word, at most twenty seconds. */
function awaitConnection(): Promise<void> {
  if (typeof navigator === "undefined" || navigator.onLine !== false) return Promise.resolve();
  return new Promise((resolve) => {
    function back() {
      clearTimeout(limit);
      window.removeEventListener("online", back);
      resolve();
    }
    const limit = setTimeout(back, 20_000);
    window.addEventListener("online", back);
  });
}

/** The gap before the next ask, and then the connection. */
export async function pauseBeforeAsking(milliseconds: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
  await awaitConnection();
}

/** A file the network broke off on the way is asked for again, up to three times. */
export async function loadAgain<T>(load: () => Promise<T>): Promise<T> {
  for (const wait of ASK_AGAIN_MS) {
    try {
      return await load();
    } catch (cause) {
      // A file the server no longer has is not coming back by asking again.
      if (await buildReplaced(cause)) throw cause;
      await pauseBeforeAsking(wait);
    }
  }
  return load();
}
