/**
 * `@ohmail/client-engine/diagnostics`: the local diagnostic file's builder, `@trafficflow/core/diagnostics`, for the phone,
 * which reaches core only through this package, builds the file with the desktop's one builder.
 * An entrance of its own: the package's main one is what every window loads as it starts. A change is made in core. This package's tests hold the mirror's entity types equal to the
 * builder's list.
 */
export {
  DIAGNOSTIC_FILE_NAME,
  DIAGNOSTIC_LOG_LINES,
  buildDiagnosticBundle,
  diagnosticInstall,
  readSelfCheck,
  renderDiagnosticBundle,
  selfCheckSaid,
  supportBlock,
  supportBody,
  supportFacts,
  supportMailto,
  withSupportBlock,
  withoutSupportBlock,
  SUPPORT_ADDRESS,
  type SupportFacts,
  type SupportMailboxInput,
  type SupportWords,
  type DiagnosticBundle,
  type DiagnosticInput,
  type DiagnosticInstallRecord,
  type DiagnosticMailboxInput,
  type SelfCheck,
  type SelfCheckDiffer,
  type SelfCheckSaid,
  type SelfCheckUnreadable,
} from "@trafficflow/core/diagnostics";
