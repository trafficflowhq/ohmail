#!/usr/bin/env bash
# apt-patience.sh: a package mirror that stops sending in the middle of a file is asked again after fifteen seconds.
#
# apt waits two minutes for a silent server and asks it three times, for each file. On 26 December a stalled mirror
# took 51 of the 60 minutes a test shard has, before its first test. Hosted Linux runners only: elsewhere nothing is written.
set -euo pipefail
[ "$(uname -s)" = Linux ] && command -v apt-get >/dev/null || exit 0
[ "${RUNNER_ENVIRONMENT:-github-hosted}" = github-hosted ] || exit 0
printf '%s\n' 'Acquire::http::Timeout "15";' 'Acquire::https::Timeout "15";' 'Acquire::Retries "8";' |
  sudo tee "${APT_PATIENCE_FILE:-/etc/apt/apt.conf.d/80-patience}" >/dev/null
