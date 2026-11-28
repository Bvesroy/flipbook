#!/usr/bin/env bash
# scripts/git/bookintel-verify.sh
#
# Non-destructive Batch 4 "Book Intelligence" pre-release gate.
#
# Stages:
#   1. node tools/bookintel-check.js                 (interface / schema gate)
#   2. node --check on every main/bookintel/*.js and renderer/bookintel/*.js
#   3. every test/bookintel-*.test.js that exists, via the project's Electron
#      test command from docs/bookintel/AGENT-CONTRACT.md section 7
#
# Hard rules:
#   - no npm install, no npm commands, no git commands
#   - no writes to the repository; reads only (node --check parses without
#     resolving require, and bookintel-check.js uses an in-memory database)
#   - no git hooks created or modified
#   - exits 0 only if every stage that ran succeeded; 1 otherwise
#
# Override the Electron binary with BOOKINTEL_VERIFY_ELECTRON=/path/to/electron.

set -o pipefail

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
project_root=$(CDPATH= cd -- "$script_dir/../.." && pwd)
cd "$project_root" || exit 1

node_bin=${BOOKINTEL_VERIFY_NODE:-node}
electron_bin=${BOOKINTEL_VERIFY_ELECTRON:-$project_root/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron}

overall=0
stages_run=0
stages_failed=0

hr() { printf '%s\n' '------------------------------------------------------------------------'; }

fail() {
  overall=1
  stages_failed=$((stages_failed + 1))
  printf 'FAIL  %s\n' "$1"
}

pass() { printf 'PASS  %s\n' "$1"; }
info() { printf 'INFO  %s\n' "$1"; }

hr
printf 'Book Intelligence — non-destructive release verification\n'
printf 'root: %s\n' "$project_root"
hr

# ---------------------------------------------------------------- stage 1
printf '\n[1/3] Interface check: node tools/bookintel-check.js\n'
if ! command -v "$node_bin" >/dev/null 2>&1; then
  fail "stage 1: node executable not found: $node_bin"
else
  stages_run=$((stages_run + 1))
  "$node_bin" tools/bookintel-check.js
  rc=$?
  if [ "$rc" -eq 0 ]; then
    pass 'stage 1: bookintel-check exited 0'
  else
    fail "stage 1: bookintel-check exited $rc"
  fi
fi

# ---------------------------------------------------------------- stage 2
printf '\n[2/3] Syntax check: main/bookintel/*.js and renderer/bookintel/*.js\n'
shopt -s nullglob
main_files=(main/bookintel/*.js)
renderer_files=(renderer/bookintel/*.js)
shopt -u nullglob

if [ "${#main_files[@]}" -eq 0 ]; then
  fail 'stage 2: no main/bookintel/*.js files found'
fi
if [ "${#renderer_files[@]}" -eq 0 ]; then
  fail 'stage 2: no renderer/bookintel/*.js files found'
fi

if ! command -v "$node_bin" >/dev/null 2>&1; then
  fail 'stage 2: node executable not found'
else
  stages_run=$((stages_run + 1))
  syntax_failures=0
  checked=0
  for file in "${main_files[@]}" "${renderer_files[@]}"; do
    checked=$((checked + 1))
    if "$node_bin" --check "$file"; then
      printf '  ok   %s\n' "$file"
    else
      printf '  bad  %s\n' "$file"
      syntax_failures=$((syntax_failures + 1))
    fi
  done
  if [ "$syntax_failures" -eq 0 ]; then
    pass "stage 2: $checked file(s) parsed cleanly"
  else
    fail "stage 2: $syntax_failures of $checked file(s) failed node --check"
  fi
fi

# ---------------------------------------------------------------- stage 3
printf '\n[3/3] Book Intelligence tests: test/bookintel-*.test.js\n'
shopt -s nullglob
test_files=(test/bookintel-*.test.js)
shopt -u nullglob

if [ "${#test_files[@]}" -eq 0 ]; then
  info 'stage 3: no test/bookintel-*.test.js files exist yet — skipped (not a behavioural pass)'
elif [ ! -x "$electron_bin" ]; then
  fail "stage 3: Electron binary not executable: $electron_bin"
else
  stages_run=$((stages_run + 1))
  printf '  running %s test file(s) with ELECTRON_RUN_AS_NODE=1\n' "${#test_files[@]}"
  ELECTRON_RUN_AS_NODE=1 "$electron_bin" --test "${test_files[@]}"
  rc=$?
  if [ "$rc" -eq 0 ]; then
    pass "stage 3: ${#test_files[@]} test file(s) exited 0"
  else
    fail "stage 3: Electron test runner exited $rc"
  fi
fi

# ---------------------------------------------------------------- report
hr
if [ "$overall" -eq 0 ]; then
  printf 'PASS  Book Intelligence verification succeeded (%s stage(s), 0 failed)\n' "$stages_run"
else
  printf 'FAIL  Book Intelligence verification failed (%s stage(s), %s failed)\n' "$stages_run" "$stages_failed"
fi
hr
exit "$overall"
