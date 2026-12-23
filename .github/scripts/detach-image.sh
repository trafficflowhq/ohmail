#!/usr/bin/env bash
# detach-image.sh — lets go of a mounted disk image, and calls it done when the image is gone.
#
#   bash .github/scripts/detach-image.sh MOUNT [force]
#
# On a hosted Mac something is often still looking at a volume, and `hdiutil detach` answers "couldn't eject, Resource
# busy". The volume can be unmounted by then, or the image leaves by itself a moment later: a second detach of the
# folder then finds nothing there and fails. So the device is read first, and after a failed detach `hdiutil info`
# says whether it is still attached. Four tries with growing waits. `force` is for an image that was only read: the
# last try then forces it, and an unmounted one that will not leave is no failure. An image that was written to is
# never forced, and has to leave before it can be converted.
#
# build.yml's macos-sign holds the signing identity, so it has no checkout to run a script from and carries this function
# as it stands here: test/detach-image.test.ts holds the two equal and drives it against a fake hdiutil.
# Bash 3.2 (macOS).
set -euo pipefail

detach() {
  local dev parent info pause rc
  parent="$(df -P "$(dirname "$1")" | awk 'NR == 2 { print $1 }')"
  dev="$(df -P "$1" 2> /dev/null | awk 'NR == 2 { print $1 }')" || dev=""
  if [ -z "$dev" ] || [ "$dev" = "$parent" ]; then echo "$1 holds no disk image any more"; return 0; fi
  dev="${dev%s[0-9]*}"
  for pause in 3 6 12 5; do
    rc=0
    if [ "$pause" -eq 5 ] && [ "${2:-}" = force ]; then hdiutil detach -force "$dev" || rc=$?; else hdiutil detach "$dev" || rc=$?; fi
    [ "$rc" -ne 0 ] || return 0
    sleep "$pause"
    if info="$(hdiutil info)"; then
      case "$info" in
        *"$dev"[s[:space:]]*) ;;
        *) echo "::warning title=Detached late%3A hdiutil-busy::the detach of $1 exited $rc, and the image was gone $pause seconds later"; return 0 ;;
      esac
    fi
    echo "::warning title=Detach not done%3A hdiutil-busy::the detach of $1 exited $rc and $dev is still attached after $pause seconds"
  done
  if [ "${2:-}" = force ] && [ "$(df -P "$1" | awk 'NR == 2 { print $1 }')" = "$parent" ]; then
    echo "$1 is unmounted; $dev stays attached until this machine ends"
    return 0
  fi
  return "$rc"
}

detach "$@"
