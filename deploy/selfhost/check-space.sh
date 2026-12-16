#!/usr/bin/env bash
# Run from the same directory as the live Compose project.
set -o pipefail
status=0

# Each service has one writable data mount. Do not guess between mounts.
data_path() {
  local container
  container=$(docker compose ps -q "$1") || return 1
  [[ -n $container && $container != *$'\n'* ]] || return 1
  docker inspect --format '{{range .Mounts}}{{if .RW}}{{println .Destination}}{{end}}{{end}}' "$container"
}

check_space() {
  local path usage total free used available
  if ! path=$(data_path "$1") || [[ $path != /* || $path == *$'\n'* ]] ||
    ! usage=$(docker compose exec -T "$1" df -Pk "$path" | awk 'NR == 2 {print $2, $4, $5}') ||
    [[ ! $usage =~ ^([0-9]+)\ ([0-9]+)\ ([0-9]{1,3})%$ ]]; then
    echo "Cannot check $1. Check docker compose ps and the data volume." >&2
    status=1
    return
  fi
  total=$((10#${BASH_REMATCH[1]}))
  free=$((10#${BASH_REMATCH[2]}))
  used=$((10#${BASH_REMATCH[3]}))
  available=$(LC_ALL=C awk -v free="$free" 'BEGIN {printf "%.2f", int(free * 100 / 1048576) / 100}')
  if (( free < 5 * 1048576 )); then
    echo "$1 is $used% full. $available GiB free, 5 GiB needed before updating." >&2
    echo 'To free space, run docker image prune -a to remove all images no container uses, including old release images.' >&2
    status=1
  elif (( total <= 64 * 1048576 && used >= 90 )); then
    echo "Warning: $1 is $used% full. $available GiB free. Monitor space during the update." >&2
  else
    echo "$1 has $available GiB free."
  fi
}

check_space db
check_space rustfs
if (( status )); then
  echo "To skip this check, verify space manually and run the update starting at docker compose pull." >&2
fi
exit "$status"
