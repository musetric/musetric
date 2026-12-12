#!/bin/bash
set -euo pipefail
root=$(git rev-parse --show-toplevel)
out=$(mktemp)

repeat() {
  local label=$1 turns=$2 code
  shift 2
  for turn in $(seq "$turns"); do
    code=0
    cargo test -p musetric-native-engine --locked "$@" > "$out" 2>&1 || code=$?
    echo "$label $turn: exit $code, $(grep -c '^test .* ok$' "$out") ok, $(grep -c '^test .* FAILED$' "$out") failed"
    if [ "$code" != 0 ]; then
      grep -E -A 2 '^test .* FAILED$|^---- |panicked at|^error|signal' "$out" | sed "s/^/$label $turn: /" || true
      grep -E '^told at' "$out" | sed "s/^/$label $turn: /" || true
    fi
  done
}

tell_all() {
  cargo test -p musetric-native-engine --locked --test reopening keeps_the_cursor -- --nocapture 2>&1 | grep -E '^told at the turn|^error' | sed 's/^/all: /'
}

case $1 in
  turns)
    git -C "$root" apply --verbose "$root/.github/temporary/tellsOfTurns.patch"
    tell_all
    repeat turns 200 --test reopening keeps_the_cursor
    ;;
  "looks twice")
    git -C "$root" apply --verbose "$root/.github/temporary/tellsOfTurns.patch" "$root/.github/temporary/looksTwice.patch"
    tell_all
    repeat looks 200 --test reopening keeps_the_cursor
    ;;
  studio)
    repeat studio 16 --test studio
    ;;
  *)
    echo "unknown part: $1"
    exit 1
    ;;
esac
