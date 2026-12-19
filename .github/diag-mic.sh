#!/bin/bash
# Diagnostic only, never merged: runs the engine's tests as the apple job does, twice, then one studio test 51 times, three at once.
set -u
cd packages/server
for round in 1 2; do
  echo "== whole engine, round $round"
  cargo nextest run -p musetric-native-engine --locked --no-fail-fast || true
done
bin=$(cargo test -p musetric-native-engine --locked --test studio --no-run --message-format=json 2>/dev/null | grep '"executable":"' | sed -E 's/.*"executable":"([^"]+)".*/\1/' | tail -1)
echo "== studio binary $bin"
cd ../nativeEngine
test=microphone::goes_on_with_a_microphone_that_numbers_its_frames_anew
out="$RUNNER_TEMP/diag"
mkdir -p "$out"
run_copy() {
  for i in $(seq 17); do
    "$bin" --exact "$test" --nocapture > "$out/$1-$i.txt" 2>&1
  done
}
run_copy a &
run_copy b &
run_copy c &
wait
passed=0
failed=0
for file in "$out"/*.txt; do
  if grep -q "test result: ok" "$file"; then
    passed=$((passed + 1))
  else
    failed=$((failed + 1))
    echo "== FAILED $(basename "$file")"
    grep "DIAG\|panicked\|sung at" "$file"
  fi
done
echo "== summaries"
grep -h "^DIAG [0-9]* ms: song" "$out"/*.txt | cut -c1-400
echo "== the test alone: $passed passed, $failed failed"
