#!/usr/bin/env bash
# Runs independent test programs (ent, rngtest, dieharder) on the output of the real generator. Not part of CI.
#
#   services/rng/scripts/external-validation.sh <seed label | os> [> report.txt]
#
# Needs: ent, rng-tools5 (rngtest), dieharder; 4 GB of free space in $TMPDIR. Takes 5 to 10 minutes on 4 cores.
# A dieharder test that says WEAK or FAILED is repeated on a new, independent sample; both results are printed.
# The script only reports. It exits with an error when a tool could not do its work, not when a result is bad: read them.
set -euo pipefail

SEED=${1:?usage: external-validation.sh <seed label | os>}
SAMPLE=2000000000 # bytes; more than any test below reads (checked: dieharder stops with an error at the end of its input)
HERE=$(cd "$(dirname "$0")" && pwd)
cd "$HERE/../../.."
DIR=$(mktemp -d)
trap 'rm -rf "$DIR"' EXIT
export DIR

generate() { npx tsx "$HERE/export-random.ts" "$@"; }

# Every dieharder test marked Good, except 17 (GCD: reads 8 GB). 5-7 are marked Suspect and 14 Do Not Use by its author.
TESTS='-d 0
-d 1
-d 2
-d 3
-d 4
-d 8
-d 9
-d 10
-d 11
-d 12
-d 13
-d 15
-d 16
-d 100
-d 101
-d 102
-d 200 -n 2
-d 200 -n 8
-d 201 -n 2
-d 202 -n 5
-d 203 -n 0
-d 203 -n 3
-d 204
-d 205
-d 206
-d 207
-d 208
-d 209'

# Reads the sample as a stream (-g 200), not as a file (-g 201): dieharder reads a file again from the start when it is too
# short, but stops at the end of a stream. So no result here can come from data used twice within a test.
run_dieharder() {
  local file=$1 out; shift
  out=$(dieharder -g 200 "$@" -D test_name -D ntuple -D tsamples -D psamples -D pvalues -D assessment < "$file" 2>&1) || true
  if ! grep -qE 'PASSED|WEAK|FAILED' <<< "$out" || grep -q Error <<< "$out"; then echo "NO RESULT for dieharder $*: $out"; return 1; fi
  sed "s/\$/  [$*]/" <<< "$out"
}
export -f run_dieharder
dieharder_all() { xargs -P 4 -L 1 bash -c 'run_dieharder "$@"' _ "$1"; }

section() { printf '\n=== %s\n' "$*"; }

section "Versions, $(date -u +%FT%TZ), commit $(git rev-parse --short HEAD), seed '$SEED'"
echo "node $(node --version), openssl $(node -p process.versions.openssl)"
dieharder -h 2>&1 | grep -o 'dieharder version [0-9.]*' || true
rngtest --version | head -1
dpkg-query -W dieharder ent rng-tools5 2>/dev/null || true

section "Sample: export-random.ts $SAMPLE $SEED"
generate "$SAMPLE" "$SEED" > "$DIR/sample"
[ "$(stat -c %s "$DIR/sample")" = "$SAMPLE" ]
sha256sum < "$DIR/sample"
head -c 100000000 "$DIR/sample" > "$DIR/first100MB"

section "ent, first 100,000,000 bytes"
ent "$DIR/first100MB"
section "ent -b (bits), first 100,000,000 bytes"
ent -b "$DIR/first100MB"

for blocks in 2000 39999; do
  section "rngtest -c $blocks (FIPS 140-2, blocks of 20,000 bits)"
  rngtest -c "$blocks" < "$DIR/first100MB" 2>&1 | grep 'FIPS' || true # exit status 1 when a block fails, which is expected now and then
done

section "Roulette wheel: 10,000,000 draws of int(0, 36)"
generate 10000000 "$SEED" wheel > "$DIR/wheel"
npx tsx "$HERE/wheel-check.ts" "$DIR/wheel"
ent "$DIR/wheel" | head -1
echo "(the maximum for 37 values is log2(37) = 5.209453)"

section "dieharder: test | ntuple | tsamples | psamples | p-value | assessment"
dieharder_all "$DIR/sample" <<< "$TESTS" | sort | tee "$DIR/results"
echo "p-values: $(wc -l < "$DIR/results"), PASSED $(grep -c PASSED "$DIR/results" || true), WEAK $(grep -c WEAK "$DIR/results" || true), FAILED $(grep -c FAILED "$DIR/results" || true)"

grep -E 'WEAK|FAILED' "$DIR/results" | sed 's/.*\[\(.*\)\]$/\1/' | sort -u > "$DIR/again" || true
if [ -s "$DIR/again" ]; then
  RERUN=$([ "$SEED" = os ] && echo os || echo "$SEED-rerun")
  section "dieharder again for tests with WEAK or FAILED, on a new sample, seed '$RERUN'"
  generate "$SAMPLE" "$RERUN" > "$DIR/sample"
  dieharder_all "$DIR/sample" < "$DIR/again" | sort
fi
