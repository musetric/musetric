#!/bin/bash
# Diagnostic only, never merged: the engine's tests twice as the apple job runs them, then one studio test 51 times, three at once, with the input thread raised; with ab=1 also 51 times kept at its priority, alternating.
set -u
ab=1
cd packages/server
for round in; do
  echo "== whole engine, round $round"
  cargo nextest run -p musetric-native-engine --locked --no-fail-fast || true
done
bin=$(cargo test -p musetric-native-engine --locked --test studio --no-run --message-format=json 2>/dev/null | grep '"executable":"' | sed -E 's/.*"executable":"([^"]+)".*/\1/' | tail -1)
echo "== studio binary $bin"
cd ../nativeEngine
test=microphone::goes_on_with_a_microphone_that_numbers_its_frames_anew
out="$RUNNER_TEMP/diag"
mkdir -p "$out/raised" "$out/kept"
run_copy() {
  local i
  for i in $(seq 4); do
    if [ "$ab" = 1 ] && [ $(( (i + $2) % 2 )) = 0 ]; then
      DIAG_KEEP_PRIORITY=1 "$bin" --exact "$test" --nocapture > "$out/kept/$1-$i.txt" 2>&1
    fi
    "$bin" --exact "$test" --nocapture > "$out/raised/$1-$i.txt" 2>&1
    if [ "$ab" = 1 ] && [ $(( (i + $2) % 2 )) = 1 ]; then
      DIAG_KEEP_PRIORITY=1 "$bin" --exact "$test" --nocapture > "$out/kept/$1-$i.txt" 2>&1
    fi
  done
}
run_copy a 0 &
run_copy b 1 &
run_copy c 0 &
wait
for variant in raised kept; do
  passed=0
  failed=0
  for file in "$out/$variant"/*.txt; do
    [ -e "$file" ] || continue
    if grep -q "test result: ok" "$file"; then
      passed=$((passed + 1))
    else
      failed=$((failed + 1))
      echo "== FAILED $variant $(basename "$file")"
      grep "panicked\|DIAG\|sung at\|frames from" "$file" | cut -c1-400
    fi
  done
  echo "== the test alone, $variant: $passed passed, $failed failed"
  grep -h "^DIAG qos" "$out/$variant"/*.txt | sort | uniq -c
  grep -h "^DIAG input" "$out/$variant"/*.txt 2>/dev/null | sed -E 's/.*longest_ms=([0-9.]+) over_60ms=([0-9]+) over_120ms=([0-9]+).*/\1 \2 \3/' | sort -n > "$out/$variant.waits"
  lines=$(wc -l < "$out/$variant.waits" | tr -d ' ')
  if [ "$lines" -gt 0 ]; then
    over_60=0
    over_120=0
    while read -r _ sixty hundred; do
      over_60=$((over_60 + sixty))
      over_120=$((over_120 + hundred))
    done < "$out/$variant.waits"
    echo "== longest wait per input thread, $variant ($lines threads), ms: min $(head -1 "$out/$variant.waits" | cut -d' ' -f1), median $(sed -n "$(( (lines + 1) / 2 ))p" "$out/$variant.waits" | cut -d' ' -f1), max $(tail -1 "$out/$variant.waits" | cut -d' ' -f1); waits over 60 ms $over_60, over 120 ms $over_120"
    echo "== all longest waits, $variant: $(cut -d' ' -f1 "$out/$variant.waits" | tr '\n' ' ')"
  fi
done
