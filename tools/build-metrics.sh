#!/usr/bin/env bash
# Records a real build/verification run as structured metrics for the quality
# gate. Every stage is timed here; nothing is estimated.
#
#   tools/build-metrics.sh [output.json]
set -u
OUT="${1:-build/swarm/build-metrics.json}"
mkdir -p "$(dirname "$OUT")"
ELECTRON=./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
START=$(python3 -c 'import time;print(int(time.time()*1000))')
declare -a NAMES DURS STATUSES
fail=0

stage() {
  local name="$1"; shift
  local t0 t1 dur status
  t0=$(python3 -c 'import time;print(int(time.time()*1000))')
  if "$@" >/tmp/build-stage-"$name".log 2>&1; then status=PASS; else status=FAILED; fail=1; fi
  t1=$(python3 -c 'import time;print(int(time.time()*1000))')
  dur=$((t1 - t0))
  NAMES+=("$name"); DURS+=("$dur"); STATUSES+=("$status")
  printf '  %-14s %-7s %6sms\n' "$name" "$status" "$dur"
}

echo "build:"
stage syntax bash -c 'for f in main/*.js renderer/*.js preload.js main.js tools/bench/*.js test/progressive-stream.test.js; do node --check "$f" || exit 1; done'
stage unit bash -c "ELECTRON_RUN_AS_NODE=1 $ELECTRON --test-concurrency=1 --test-force-exit --test test/stream.test.js test/progressive-stream.test.js"
stage suite bash -c "ELECTRON_RUN_AS_NODE=1 $ELECTRON --test-concurrency=1 --test-force-exit --test test/*.test.js"
stage bench bash -c "ELECTRON_RUN_AS_NODE=1 $ELECTRON tools/bench-cloud-stream.js --only=large-plain --quiet"

END=$(python3 -c 'import time;print(int(time.time()*1000))')
export OUT START END fail
export NAMES_JOINED="$(IFS=,; echo "${NAMES[*]}")"
export DURS_JOINED="$(IFS=,; echo "${DURS[*]}")"
export STATUS_JOINED="$(IFS=,; echo "${STATUSES[*]}")"

python3 - "$OUT" <<'PY'
import json, os, sys
out = sys.argv[1]
names = os.environ['NAMES_JOINED'].split(',')
durs = [float(x) for x in os.environ['DURS_JOINED'].split(',')]
statuses = os.environ['STATUS_JOINED'].split(',')
total = int(os.environ['END']) - int(os.environ['START'])
stages = dict(zip(names, durs))
stage_sum = sum(durs)
doc = {
    'exit_code': int(os.environ['fail']),
    'success': os.environ['fail'] == '0',
    'total_duration_ms': total,
    'uninstrumented_overhead_ms': max(0.0, total - stage_sum),
    'stages': stages,
    'stage_list': [{'name': n, 'status': s, 'duration_ms': d} for n, s, d in zip(names, durs, statuses)],
    'required_stages': ['syntax', 'unit', 'suite']
}
json.dump(doc, open(out, 'w'), indent=2)
print(f'\nwrote {out}: exit={doc["exit_code"]} total={total}ms stages={stage_sum:.0f}ms')
PY
exit "$fail"
