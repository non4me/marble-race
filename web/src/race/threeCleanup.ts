// Three.js teardown helper. three's WebGLRenderer.dispose() only drops the
// renderer's own state — it does NOT free the GPU/heap memory held by the
// geometries, materials and textures in a scene. Both 3D views (Race3D,
// LotteryIntro) build a fresh scene per round (a new course, fresh flag-skinned
// marbles), so without an explicit traversal every round leaks a whole scene's
// worth of buffers and, worst of all, the per-marble CanvasTextures (each backed
// by a 256×256 canvas). disposeObject3D walks an object tree and releases all of
// it, so it must be called on the scene root before disposing the renderer.

import type * as THREE from "three";

// hasDispose narrows an unknown value to something with a dispose() method.
function hasDispose(value: unknown): value is { dispose: () => void } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { dispose?: unknown }).dispose === "function"
  );
}

// disposeMaterial frees a material and every texture it references (map,
// emissiveMap, normalMap, …) — texture slots are plain properties on the
// material, so we scan its own values for anything that is a three Texture.
function disposeMaterial(material: THREE.Material): void {
  for (const value of Object.values(material as unknown as Record<string, unknown>)) {
    if (value && (value as THREE.Texture).isTexture && hasDispose(value)) value.dispose();
  }
  material.dispose();
}

// disposeObject3D frees the geometry, material(s) and material textures of every
// node under root. Nodes with neither (groups, lights, cameras) are skipped.
export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const node = obj as { geometry?: unknown; material?: THREE.Material | THREE.Material[] };
    if (hasDispose(node.geometry)) node.geometry.dispose();
    const material = node.material;
    if (material) {
      for (const m of Array.isArray(material) ? material : [material]) disposeMaterial(m);
    }
  });
}
