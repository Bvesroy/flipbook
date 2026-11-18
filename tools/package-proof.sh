#!/usr/bin/env bash
# Packages the evidence for a change: the code, the measurements it produced and
# the report shape a reviewer needs. Deliberately excludes node_modules and any
# user data.
#
#   tools/package-proof.sh [output.zip]
set -eu
OUT="${1:-build/swarm/flipbook-cloud-stream-proof.zip}"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

FILES=(
  main/stream.js
  main/range-queue.js
  main/remote-cache.js
  main/remote-metrics.js
  main/ipc.js
  preload.js
  renderer/viewer.js
  docs/performance-contract.md
  docs/benchmarks/baseline.json
  docs/benchmarks/progressive.json
  tools/bench-cloud-stream.js
  tools/bench/fixtures.js
  tools/bench/range-server.js
  tools/build-metrics.sh
  test/progressive-stream.test.js
  build/swarm/tests.xml
  build/swarm/build-metrics.json
)

mkdir -p "$STAGE/bundle"
: >"$STAGE/bundle/MANIFEST.txt"
{
  echo "flipbook — cloud streaming proof bundle"
  echo "built: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo
} >>"$STAGE/bundle/MANIFEST.txt"

for f in "${FILES[@]}"; do
  [ -f "$f" ] || continue
  mkdir -p "$STAGE/bundle/$(dirname "$f")"
  cp "$f" "$STAGE/bundle/$f"
  printf '%s  %s\n' "$(shasum -a 256 "$f" | cut -d' ' -f1)" "$f" >>"$STAGE/bundle/MANIFEST.txt"
done

mkdir -p "$(dirname "$OUT")"
rm -f "$OUT"
(cd "$STAGE/bundle" && zip -q -r - . >/dev/null)
(cd "$STAGE/bundle" && zip -q -r "$(cd - >/dev/null && pwd)/$OUT" . >/dev/null)
echo "wrote $OUT ($(du -h "$OUT" | cut -f1))"
shasum -a 256 "$OUT"
