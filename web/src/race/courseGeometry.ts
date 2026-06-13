// TypeScript mirror of the Go sim.CourseDesc served by GET /api/course. Field
// names match the json: tags exactly so the response deserializes with no
// remapping. The geometry is single-sourced in the server sim, so the renderer
// can never drift from the physics.

import { RequestError } from "../api/client";

export type Vec3 = [number, number, number];

export interface ColliderDesc {
  kind: "plane" | "box" | "sphere" | "capsule" | "tube" | "unknown";
  n?: Vec3; // plane normal
  d?: number; // plane offset
  center?: Vec3; // box/sphere centre
  half?: Vec3; // box half-extents
  axes?: [Vec3, Vec3, Vec3]; // box orthonormal axes
  r?: number; // sphere/capsule/tube radius
  a?: Vec3; // capsule/tube segment start
  b?: Vec3; // capsule/tube segment end
}

// A dynamic (time-varying) course node: its kind and rest collider. The renderer
// builds one static mesh from the rest geometry and animates it each frame from
// the Timeline's per-frame NodeState channel (kind/a/b/scale/active).
export type NodeKind = "mine" | "barrier" | "platform" | "seesaw" | "connector";

export interface NodeDesc {
  kind: NodeKind;
  collider: ColliderDesc; // rest geometry to build the mesh from
}

export interface CourseDesc {
  gravity: Vec3;
  centerline: Vec3[];
  gates: number[];
  spawns: Vec3[];
  colliders: ColliderDesc[];
  nodes?: NodeDesc[]; // dynamic nodes; absent for static courses
  radius: number; // effective marble radius the sim runs this course at; size the rendered spheres from it
}

// A course is a pure function of (track, version, n), so each distinct geometry
// is fetched once and memoized for the lifetime of the page.
const cache = new Map<string, Promise<CourseDesc>>();

export function fetchCourse(track: string, version: string, n: number): Promise<CourseDesc> {
  const key = `${track}@${version}:${n}`;
  return memoized(key, `track=${encodeURIComponent(track)}&version=${encodeURIComponent(version)}&n=${n}`);
}

// fetchRoundCourse fetches the live round's seed-derived geometry. A procedural
// track's layout differs every race, so it is keyed by round_id rather than
// (track, version, n). The server serves it only from RACING onward and returns
// geometry only — never the seed. This is the path the 3D renderer uses.
export function fetchRoundCourse(roundId: string): Promise<CourseDesc> {
  return memoized(`round:${roundId}`, `round_id=${encodeURIComponent(roundId)}`);
}

// memoized fetches /api/course?<query> once per cache key for the page lifetime,
// dropping a rejected lookup so a transient failure can be retried.
function memoized(key: string, query: string): Promise<CourseDesc> {
  let pending = cache.get(key);
  if (!pending) {
    pending = load(query);
    pending.catch(() => cache.delete(key));
    cache.set(key, pending);
  }
  return pending;
}

async function load(query: string): Promise<CourseDesc> {
  const resp = await fetch(`/api/course?${query}`);
  const text = await resp.text();
  const body = text ? JSON.parse(text) : {};
  if (!resp.ok) {
    throw new RequestError(resp.status, body.error ?? "UNKNOWN", body.detail ?? resp.statusText);
  }
  return body as CourseDesc;
}
