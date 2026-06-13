//go:build js && wasm

// Command sim-wasm compiles the deterministic race simulator to WebAssembly so
// the browser can independently re-run a settled round from its revealed seed
// and confirm the published outcome — the verifiable half of provably-fair.
//
// It exposes one global function:
//
//	marbleSimulate(seedHex, descriptorJSON) -> { ok, outcome } | { ok:false, error }
//
// where outcome is the JSON-encoded sim.Outcome (finish, checkpoints, timeline).
// The same source powers the server, the replay CLI, and this WASM build, so a
// match is meaningful: identical code, identical math.
package main

import (
	"encoding/json"
	"syscall/js"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/sim"
)

func result(m map[string]any) any { return js.ValueOf(m) }

func fail(msg string) any { return result(map[string]any{"ok": false, "error": msg}) }

// simulate(seedHex, descriptorJSON) re-runs the race and returns the outcome
// JSON. Pure: no IO, no clock — deterministic in seed + descriptor.
func simulate(_ js.Value, args []js.Value) any {
	if len(args) < 2 {
		return fail("usage: marbleSimulate(seedHex, descriptorJSON)")
	}
	seed, err := domain.SeedFromHex(args[0].String())
	if err != nil {
		return fail(err.Error())
	}
	var desc sim.RaceDescriptor
	if err := json.Unmarshal([]byte(args[1].String()), &desc); err != nil {
		return fail("bad descriptor: " + err.Error())
	}
	out, err := sim.SimulateAny(desc, seed)
	if err != nil {
		return fail(err.Error())
	}
	b, err := json.Marshal(out)
	if err != nil {
		return fail(err.Error())
	}
	return result(map[string]any{"ok": true, "outcome": string(b)})
}

func main() {
	js.Global().Set("marbleSimulate", js.FuncOf(simulate))
	select {} // keep the Go runtime alive so the exported func stays callable
}
