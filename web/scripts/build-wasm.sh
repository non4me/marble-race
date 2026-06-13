#!/usr/bin/env bash
# Build the provably-fair simulator to WebAssembly and stage it (plus Go's
# wasm_exec.js runtime shim) into web/public/ so Vite bundles them into dist/.
# Run from anywhere; paths are resolved relative to this script.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
out="$repo/web/public"

mkdir -p "$out"
( cd "$repo" && GOOS=js GOARCH=wasm go build -o "$out/sim.wasm" ./cmd/sim-wasm )

goroot="$(go env GOROOT)"
shim="$goroot/lib/wasm/wasm_exec.js"
[ -f "$shim" ] || shim="$goroot/misc/wasm/wasm_exec.js"
cp "$shim" "$out/wasm_exec.js"

echo "built $out/sim.wasm ($(du -h "$out/sim.wasm" | cut -f1)) + wasm_exec.js"
