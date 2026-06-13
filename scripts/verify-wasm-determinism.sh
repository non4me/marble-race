#!/usr/bin/env bash
# verify-wasm-determinism.sh — builds the simulator to WASM and asserts it
# reproduces the native 3D golden outcomes bit-for-bit for every registered
# course (provably-fair gate).
#
# Run from the repo root: scripts/verify-wasm-determinism.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Each course: golden file + the descriptor it was generated with. The
# descriptors MUST match golden3DCourses() in internal/sim/simulate3d_golden_test.go.
cat > "$TMP/test_v1.desc.json" <<'JSON'
{"track_id":"test","track_version":"v1","marble_count":8,"forms":[2,-1,0,1,-2,0,2,-1]}
JSON
cat > "$TMP/vertical_v1.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v1","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v2.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v2","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v3.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v3","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v4.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v4","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v5.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v5","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v6.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v6","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v7.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v7","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v8.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v8","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v9.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v9","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v10.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v10","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v11.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v11","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v12.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v12","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v13.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v13","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON
cat > "$TMP/vertical_v14.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v14","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON

cat > "$TMP/vertical_v15.desc.json" <<'JSON'
{"track_id":"vertical","track_version":"v15","marble_count":8,"forms":[1,-1,2,0,-2,1,0,-1]}
JSON

# 2026-05-26 (SP9 #135 CLOSED): every registered course passes native↔wasm.
# Previous belief — that v4..v12 carried an inherent FP-rounding divergence —
# was wrong. Root cause was much simpler: the committed goldens had been
# regenerated at some past point with plain `go test -update` instead of
# `make golden`, which produced FMA-on outputs from the developer's
# darwin/arm64 box. Production marbled is built with NOFMA (Dockerfile
# fmahash=…1s), wasm has no FMA opcode — both have always been FMA-free and
# bit-identical to each other. Only the goldens were stale. Regen via
# `make golden` made the gate pass for v1..v12. The TestMain guard in
# simulate3d_golden_test.go now refuses to run if FMA is active so any
# future plain `go test -update` fails loudly instead of silently writing
# FMA-on goldens that mismatch production.
#
# Build the WASM binary with the same NOFMA gcflag the Dockerfile uses, so
# the verifier exercises the exact op-set the production server emits.
COURSES=("test_v1" "vertical_v1" "vertical_v2" "vertical_v3" \
         "vertical_v4" "vertical_v5" "vertical_v6" "vertical_v7" \
         "vertical_v8" "vertical_v9" "vertical_v10" "vertical_v11" "vertical_v12" \
         "vertical_v13" "vertical_v14" "vertical_v15")
for c in "${COURSES[@]}"; do
  golden="internal/sim/testdata/golden3d/${c}.json"
  if [[ ! -f "$golden" ]]; then
    echo "missing golden $golden — run: go test ./internal/sim -run Golden3D -update" >&2
    exit 1
  fi
done

echo "building sim.wasm (NOFMA — matches Dockerfile, keeps native==wasm) ..."
GOOS=js GOARCH=wasm go build \
  -gcflags=all=-d=fmahash=1111111111111111111111111111111111111111111111111111111111111111 \
  -o "$TMP/sim.wasm" ./cmd/sim-wasm
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" "$TMP/wasm_exec.js"

for c in "${COURSES[@]}"; do
  echo ""
  echo "=== course ${c}: wasm vs native golden ==="
  node "$ROOT/scripts/wasm-verify.mjs" \
    "$TMP/sim.wasm" "$TMP/wasm_exec.js" \
    "internal/sim/testdata/golden3d/${c}.json" \
    "$TMP/${c}.desc.json"
done
