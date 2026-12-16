import { sharedFileService, senderCheckSentence } from "@ohmail/app-logic/screener";

/** The head's sender-check sentence: the identity check first, else the shared-document warning. */
export function headSenderCheck(
  screener: Parameters<typeof senderCheckSentence>[0],
  identity: Parameters<typeof senderCheckSentence>[1] | null | undefined,
  service: ReturnType<typeof sharedFileService>,
) {
  if (identity) return senderCheckSentence(screener, identity);
  return service ? screener("shareWarning", { service }) : undefined;
}
