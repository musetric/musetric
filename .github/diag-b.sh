#!/bin/bash
# Diagnostic only, never merged: the engine's tests twice at 3 threads, then the two renumbering tests many times, three at once.
set -u
cd packages/server
for round in 1 2; do
  echo "== whole engine, round $round"
  cargo nextest run -p musetric-native-engine --locked --no-fail-fast --test-threads 3 2>&1 | grep -E "FAIL|Summary|panicked|sung at|laid from" || true
done
bin=$(cargo test -p musetric-native-engine --locked --test studio --no-run --message-format=json 2>/dev/null | grep '"executable":"' | sed -E 's/.*"executable":"([^"]+)".*/\1/' | tail -1)
echo "== studio binary $bin"
cd ../nativeEngine
out="$RUNNER_TEMP/diag"
mkdir -p "$out"
run_copy() {
  for i in $(seq "$3"); do
    "$bin" --exact "$2" > "$out/$1-$i.txt" 2>&1
  done
}
count() {
  passed=0
  failed=0
  for file in "$out"/"$1"-*.txt; do
    if grep -q "test result: ok. 1 passed" "$file"; then
      passed=$((passed + 1))
    else
      failed=$((failed + 1))
      echo "== FAILED $(basename "$file")"
      grep -E "panicked|sung at|left|right|lost|Err" "$file" | head -6
    fi
  done
  echo "== $2: $passed passed, $failed failed"
}
plain=microphone::goes_on_with_a_microphone_that_numbers_its_frames_anew
late=microphone::goes_on_with_a_microphone_that_numbers_its_frames_anew_while_the_engine_is_late
run_copy plain-a "$plain" 17 &
run_copy plain-b "$plain" 17 &
run_copy plain-c "$plain" 17 &
wait
run_copy late-a "$late" 7 &
run_copy late-b "$late" 7 &
run_copy late-c "$late" 7 &
wait
count plain "$plain"
count late "$late"
