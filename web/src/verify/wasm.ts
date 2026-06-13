// Loads Go's wasm_exec.js runtime shim and the compiled sim.wasm exactly once,
// returning the global marbleSimulate function it registers.

import type { SimFn } from "./verify";

declare global {
  interface Window {
    // Go is the class defined by wasm_exec.js.
    Go: new () => { importObject: WebAssembly.Imports; run: (i: WebAssembly.Instance) => Promise<void> };
    marbleSimulate?: SimFn;
  }
}

let pending: Promise<SimFn> | null = null;

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const el = document.createElement("script");
    el.src = src;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error(`failed to load ${src}`));
    document.head.appendChild(el);
  });
}

export function loadSimulator(): Promise<SimFn> {
  if (pending) return pending;
  pending = (async () => {
    if (typeof window.Go === "undefined") {
      await loadScript("/wasm_exec.js");
    }
    const go = new window.Go();
    const { instance } = await WebAssembly.instantiateStreaming(fetch("/sim.wasm"), go.importObject);
    // main() registers window.marbleSimulate then blocks on select{}; never
    // resolves, so we don't await it. Poll briefly for the registration.
    void go.run(instance);
    for (let i = 0; i < 100 && !window.marbleSimulate; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    if (!window.marbleSimulate) throw new Error("simulator failed to initialise");
    return window.marbleSimulate;
  })();
  return pending;
}
