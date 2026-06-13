// wasm-verify.mjs — runs the provably-fair simulator under Node's WASM runtime
// for the golden seeds and asserts its Finish/Checkpoints match the native
// golden JSON byte-for-byte. This is the native==wasm determinism gate.
//
// Usage: node wasm-verify.mjs <sim.wasm> <wasm_exec.js> <golden.json> <descriptor.json>
// The descriptor JSON must match the matching golden3DCourses() entry in the Go
// golden test (snake_case field names, as the API serializes them).
import fs from "node:fs";
import path from "node:path";

const [, , wasmPath, wasmExecPath, goldenPath, descriptorPath] = process.argv;
if (!wasmPath || !wasmExecPath || !goldenPath || !descriptorPath) {
  console.error("usage: node wasm-verify.mjs <sim.wasm> <wasm_exec.js> <golden.json> <descriptor.json>");
  process.exit(2);
}

// Re-serialize so the descriptor passed to wasm is canonical regardless of the
// file's whitespace.
const DESCRIPTOR = JSON.stringify(JSON.parse(fs.readFileSync(descriptorPath, "utf8")));

// Load Go's runtime shim (defines globalThis.Go).
await import(path.resolve(wasmExecPath));

const go = new globalThis.Go();
const bytes = fs.readFileSync(wasmPath);
const { instance } = await WebAssembly.instantiate(bytes, go.importObject);
// Start the module; it registers marbleSimulate then blocks in select{}, so
// run() never resolves — do not await it.
go.run(instance);

const golden = JSON.parse(fs.readFileSync(goldenPath, "utf8"));

let failures = 0;
for (const want of golden) {
  const res = globalThis.marbleSimulate(want.seed, DESCRIPTOR);
  if (!res || !res.ok) {
    console.error(`seed ${want.seed}: wasm error: ${res && res.error}`);
    failures++;
    continue;
  }
  const out = JSON.parse(res.outcome);
  const gotFinish = JSON.stringify(out.finish);
  const wantFinish = JSON.stringify(want.finish);
  const gotCp = JSON.stringify(out.checkpoints);
  const wantCp = JSON.stringify(want.checkpoints);
  if (gotFinish !== wantFinish || gotCp !== wantCp) {
    console.error(`seed ${want.seed}: MISMATCH`);
    console.error(`  finish      native=${wantFinish}\n              wasm  =${gotFinish}`);
    console.error(`  checkpoints native=${wantCp}\n              wasm  =${gotCp}`);
    failures++;
  } else {
    console.log(`seed ${want.seed}: ok (finish ${gotFinish})`);
  }
}

if (failures > 0) {
  console.error(`\nnative==wasm determinism FAILED: ${failures}/${golden.length} seed(s) diverged`);
  process.exit(1);
}
console.log(`\nnative==wasm determinism OK: ${golden.length} seed(s) match`);
