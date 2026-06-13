// webgl.ts probes whether the browser can actually create a WebGL context.
// Some clients (hardware acceleration disabled, remote desktop / VM sessions,
// old GPU drivers — commonly on Windows) report a <canvas> element but fail to
// give it a WebGL context. Mounting the three.js renderer there throws and the
// race would show nothing, so we detect this up front and let the caller fall
// back to the 2D lane view, which needs no GPU.

let cached: boolean | undefined;

// webglAvailable returns true if a throwaway canvas yields a webgl/webgl2
// context. The result is cached: GPU capability does not change within a page
// load, and creating probe contexts repeatedly is wasteful. It never throws.
export function webglAvailable(): boolean {
  if (cached !== undefined) return cached;
  cached = probe();
  return cached;
}

function probe(): boolean {
  try {
    if (typeof document === "undefined") return false;
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2") ||
      canvas.getContext("webgl") ||
      canvas.getContext("experimental-webgl");
    return gl != null;
  } catch {
    return false;
  }
}

// resetWebglProbeForTests clears the memoized result so tests can re-probe.
export function resetWebglProbeForTests(): void {
  cached = undefined;
}
