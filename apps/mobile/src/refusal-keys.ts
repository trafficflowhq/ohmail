/**
 * EVERY KEY A REFUSAL CAN NAME, AS A LIST. `refuse()` takes a member of this list, so a refusal that names a key the
 * list lacks does not compile. The list is what the phone's catalogue answers: each member is a sentence of the
 * namespace `phoneRefusal` (`packages/app/messages/phone.<lang>.json`), which the shell's page draws once the deck
 * is gone. Sorted; a key added to a `refuse()` call is added here, and to both catalogue files.
 */
import type { RefusalKey } from "./refusal";

export const REFUSAL_KEYS = [
  "accountErased", "admitCannotPin", "admitCleartext", "admitNoPin", "admitPinNotStored", "admitPinUnenforceable",
  "baseAddressMissing", "baseApiMixed", "baseApiNotFound", "baseApiStopped", "baseApiTimeout", "baseApiUnreachable",
  "baseCleartext", "baseNeedsTheCode", "baseNotAnAddress", "bootAccountMismatch", "bootApiBaseOffOrigin",
  "bootBadApiBase", "bootBadOrigin", "bootLocalEngineOffOrigin", "bootMirrorFailed", "bootNeedsCredential",
  "calendarCopyRemains", "calendarQueuePending", "calendarQueueUnknown", "calendarServerUnavailable",
  "connectSuperseded", "forgetCannotStart", "forgetClaimStands", "forgetEngineRemains", "forgetKeystoreRefused",
  "forgetMailRemains", "forgetServerEnded", "forgetServerOwed", "forgetServerUnreachable", "forgetStillPending",
  "helloStatus", "installMarkerUnopenable", "installMarkerUnreadable", "installPurgeFailed", "kekNotGenerated",
  "kekNotKept", "kekUnreadable", "managedDeferred", "noPairing", "notEncrypted", "notOhmail", "notPairedHere",
  "organizeHereDisconnected", "organizeHereRefused", "organizeHereStillLooking", "organizeHereUnreachable",
  "organizeHereUnreadable", "organizeStartFailed", "pairBadAddress", "pairCodeRejected", "pairEmptyToken", "pairEnded",
  "pairKeyMismatch", "pairManagedDeferred", "pairNoAccountName", "pairNoPairing", "pairNotOhmail",
  "pairNotStoredClosed", "pairNotStoredOpen", "pairOwedDeletion", "pairRedeemUnreachable", "pairUnreachable",
  "pairUnreachableWhy", "pairingsUnreadable", "phoneStateClockOff", "phoneStateMailboxFull", "phoneStateMetaFolderFull",
  "phoneStateMetaUndeletable", "phoneStateOrganizerFoldersUnavailable", "pinChanged", "serverSettingsHostHeld", "serverSettingsHostHeldUnnamed",
  "serverSettingsHostWhileOrganizing", "serverSettingsImapUnreachable", "serverSettingsRefused",
  "serversInstallUnknown", "serversPurgeRefused", "serversStopHereSettingsAnswer", "serversStopHereSettingsNewer",
  "serversStopHereSettingsUnknown", "serversStopHereSettingsUnsaved", "signInCancelled", "signInDenied",
  "signInExpired", "signInNoBrowser", "signInWrongServer", "signInNotOffered", "signInRateLimited", "signInRefused",
  "signInUnreachable", "standaloneAlreadyOpen", "standaloneAuthAppOnly", "standaloneAuthImapDisabled",
  "standaloneAuthInvalid", "standaloneAuthWebLogin", "standaloneAuthWorkspaceBlocked", "standaloneCertificateExpired",
  "standaloneCertificateName", "standaloneCertificateNotYetValid", "standaloneCertificateRefused",
  "standaloneCertificateUntrusted", "standaloneImapUnreachable", "standaloneMailboxRemoved", "standaloneNameRefused",
  "standaloneNoEncryption", "standaloneNoEngine", "standaloneNoHost", "standaloneNoPort",
  "standaloneNoSealedCredential", "standaloneNoSmtpHost", "standaloneNoSmtpPort", "standaloneNotStored",
  "standaloneOffline", "standaloneOtherMailbox", "standaloneRefused", "standaloneRemovalUnfinished",
  "standaloneSeveralMailboxes", "standaloneSignInRefused", "standaloneSmtpCertificateName",
  "standaloneSmtpCertificateRefused", "standaloneSmtpNoEncryption", "standaloneSmtpSignInRefused",
  "standaloneSmtpUnreachable", "standaloneStarttlsFailed", "standaloneStarttlsInjected", "standaloneStarttlsTimeout",
  "storeFault", "unreachable", "unreachableDns", "unreachableRefused", "unreachableTimeout", "unreachableWhy",
  "verbatimDetail",
] as const satisfies readonly RefusalKey[];

/** A key a refusal may name. */
export type ListedRefusalKey = (typeof REFUSAL_KEYS)[number];
