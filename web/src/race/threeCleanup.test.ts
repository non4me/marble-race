import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { disposeObject3D } from "./threeCleanup";

describe("disposeObject3D", () => {
  it("disposes geometry, material and every texture a material references", () => {
    const geometry = new THREE.SphereGeometry(1, 8, 6);
    const map = new THREE.Texture();
    const emissiveMap = new THREE.Texture();
    const material = new THREE.MeshStandardMaterial({ map, emissiveMap });
    const mesh = new THREE.Mesh(geometry, material);

    const geoSpy = vi.spyOn(geometry, "dispose");
    const matSpy = vi.spyOn(material, "dispose");
    const mapSpy = vi.spyOn(map, "dispose");
    const emiSpy = vi.spyOn(emissiveMap, "dispose");

    disposeObject3D(mesh);

    expect(geoSpy).toHaveBeenCalledOnce();
    expect(matSpy).toHaveBeenCalledOnce();
    expect(mapSpy).toHaveBeenCalledOnce();
    expect(emiSpy).toHaveBeenCalledOnce();
  });

  it("recurses through the whole scene graph", () => {
    const scene = new THREE.Scene();
    const childGeo = new THREE.BoxGeometry(1, 1, 1);
    const childMat = new THREE.MeshBasicMaterial();
    const child = new THREE.Mesh(childGeo, childMat);
    scene.add(child);
    // A light has neither geometry nor material — it must be skipped, not throw.
    scene.add(new THREE.HemisphereLight());

    const geoSpy = vi.spyOn(childGeo, "dispose");
    const matSpy = vi.spyOn(childMat, "dispose");

    expect(() => disposeObject3D(scene)).not.toThrow();
    expect(geoSpy).toHaveBeenCalledOnce();
    expect(matSpy).toHaveBeenCalledOnce();
  });

  it("disposes each material of a multi-material mesh", () => {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const matA = new THREE.MeshBasicMaterial();
    const matB = new THREE.MeshBasicMaterial();
    const mesh = new THREE.Mesh(geometry, [matA, matB]);

    const aSpy = vi.spyOn(matA, "dispose");
    const bSpy = vi.spyOn(matB, "dispose");

    disposeObject3D(mesh);

    expect(aSpy).toHaveBeenCalledOnce();
    expect(bSpy).toHaveBeenCalledOnce();
  });
});
