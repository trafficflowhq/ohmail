import { isMainThread, workerData } from "node:worker_threads";

// Both isolates start this file. Keep the mail engine behind the main-thread branch so the
// store worker initializes only the database transport, even in the single-file bundle.
if (isMainThread) {
  await import("./main.js");
} else if (workerData?.localStoreThread === true) {
  const { serveStoreThread } = await import("./store-thread.js");
  await serveStoreThread();
}
