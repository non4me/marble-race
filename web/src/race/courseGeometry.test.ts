import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestError } from "../api/client";
import { fetchCourse, fetchRoundCourse, type CourseDesc } from "./courseGeometry";

const desc: CourseDesc = {
  gravity: [0, -9.81, 0],
  centerline: [[0, 40, 0], [0, 0, 20]],
  gates: [0.3, 1.0],
  spawns: [[-3, 40, 0], [3, 40, 0]],
  colliders: [{ kind: "box", center: [0, 20, 10], half: [4, 0.5, 8], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }],
  radius: 0.8,
};

function ok(body: unknown): Response {
  return { ok: true, status: 200, statusText: "OK", text: async () => JSON.stringify(body) } as Response;
}

function err(status: number, body: unknown): Response {
  return { ok: false, status, statusText: "ERR", text: async () => JSON.stringify(body) } as Response;
}

describe("fetchCourse", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fetches and parses a course descriptor", async () => {
    const fetchMock = vi.fn(async () => ok(desc));
    vi.stubGlobal("fetch", fetchMock);
    const got = await fetchCourse("verticalA", "v1", 2);
    expect(got).toEqual(desc);
    expect(fetchMock).toHaveBeenCalledWith("/api/course?track=verticalA&version=v1&n=2");
  });

  it("memoizes by (track, version, n) so the geometry is fetched once", async () => {
    const fetchMock = vi.fn(async () => ok(desc));
    vi.stubGlobal("fetch", fetchMock);
    await fetchCourse("verticalB", "v1", 8);
    await fetchCourse("verticalB", "v1", 8);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws a RequestError carrying the server code and does not cache the failure", async () => {
    const fetchMock = vi.fn(async () => err(404, { error: "UNKNOWN_COURSE", detail: "no course" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchCourse("nope", "v9", 4)).rejects.toBeInstanceOf(RequestError);
    // A second call retries rather than returning the cached rejection.
    await expect(fetchCourse("nope", "v9", 4)).rejects.toBeInstanceOf(RequestError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fetches the live round's seed-derived geometry by round_id and memoizes it", async () => {
    const fetchMock = vi.fn(async () => ok(desc));
    vi.stubGlobal("fetch", fetchMock);
    const got = await fetchRoundCourse("round-7");
    expect(got).toEqual(desc);
    expect(fetchMock).toHaveBeenCalledWith("/api/course?round_id=round-7");
    await fetchRoundCourse("round-7");
    expect(fetchMock).toHaveBeenCalledTimes(1); // memoized per round id
  });
});
