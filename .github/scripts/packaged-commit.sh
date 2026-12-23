#!/usr/bin/env bash
# packaged-commit.sh: is every package of this commit built? build.yml's `packaged` job runs it on each push to next.
#
# NEEDS is that job's `needs` context: each job of PACKAGES must be in it and have ended `success`. A skipped one is as
# red as a failed one, because a skipped job alone leaves its run green, and one that `needs` no longer names is red too.
# Then the phone packages, the mail app's and the calendar app's: android.yml's own push run at GITHUB_SHA must have built both. That run starts with this one, so it is waited for, WAIT_S seconds at most.
set -uo pipefail

no() { printf '::error::%s\n' "$*"; exit 1; }
PACKAGES='engine engine-ui-smoke macos macos-sign windows linux linux-arm64 linux-rpm-install linux-flatpak'
APK='android · prebuild · gradle · debug-signed APK'

unbuilt=$(jq -er --arg all "$PACKAGES" 'if type == "object" then . as $n | (($all | split(" ")) + keys) | unique
  | map(select($n[.].result != "success") | "\(.) \($n[.].result // "is missing")") | join(", ") else error("no jobs") end' <<< "${NEEDS:-}") \
  || no "the package jobs of this run could not be read"
[ -z "$unbuilt" ] || no "not every package of $GITHUB_SHA is built: $unbuilt"

runs="repos/$GITHUB_REPOSITORY/actions/workflows/android.yml/runs?head_sha=$GITHUB_SHA&event=push&branch=next&per_page=20"
deadline=$((SECONDS + ${WAIT_S:-2700}))
said=''
while :; do
  state=$(gh api "$runs" -q '.workflow_runs | max_by(.id) // {} | "\(.id // "none") \(.status // "not started")\(if .conclusion then ", " + .conclusion else "" end)"' 2> /dev/null) || state='unread'
  [ "$state" = "$said" ] || { echo "phone package: run $state"; said=$state; }
  if [[ ${state#* } == completed* ]]; then
    ended=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/${state%% *}/jobs?per_page=100" -q "[.jobs[] | {(.name): (.conclusion // \"unfinished\")}] | add // {}
      | [.[\"$APK\"] // \"absent\", .[\"$APK (ohcal)\"] // \"calendar app absent\"] | map(select(. != \"success\")) | first // \"success\"" 2> /dev/null) || ended=''
    case "$ended" in
      success) [ "${state#*, }" = success ] || no "the phone packages of $GITHUB_SHA are not proven: run ${state%% *} concluded ${state#*, }"
        echo "every package of $GITHUB_SHA is built"; exit 0 ;;
      '') ;; # GitHub did not answer: ask again
      *) no "a phone package of $GITHUB_SHA is not built: run ${state%% *}, $ended" ;;
    esac
  fi
  [ "$SECONDS" -lt "$deadline" ] || no "the phone package of $GITHUB_SHA is not proven: run $state after the wait"
  sleep "${POLL_S:-30}"
done
