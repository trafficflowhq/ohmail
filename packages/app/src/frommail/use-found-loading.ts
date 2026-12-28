/** Whether mail is still being read for events: a local copy pending, a mirror swapping, or a first sync running. */
import { useLocalCopyPending, useMirrorReplacing, useSyncStatus } from "@ohmail/app-logic/engine";

export function useFoundLoading() {
  const sync = useSyncStatus();
  const localCopyPending = useLocalCopyPending();
  const replacing = useMirrorReplacing();
  return localCopyPending || replacing || (sync.bootstrapping && sync.failures === 0 && !sync.terminal);
}
